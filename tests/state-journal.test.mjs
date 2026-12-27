import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createStateJournal, copyState } from '../server/state-journal.mjs';
import { createSqlitePersistence } from '../server/persistence.mjs';

test('untouched history loads neither identities nor bodies across unrelated commits', () => {
  const root=mkdtempSync(join(tmpdir(),'af-cold-collections-')),path=join(root,'db.sqlite'),loaded=[];
  let disk=createSqlitePersistence(path);
  try {
    const history=Array.from({length:2000},(_,i)=>({id:'row'+i,value:i}));
    disk.save({tasks:[{id:'t',title:'Before'}],artifacts:history,events:history,communicationEvents:history});disk.close();
    disk=createSqlitePersistence(path,{onLoadDiagnostic:entry=>loaded.push(entry)});
    const journal=createStateJournal(disk.load({lazy:true}));
    assert.deepEqual(loaded,[]);
    journal.begin();journal.get('tasks','t').title='After';disk.save(journal.state,journal);journal.commit();
    assert.deepEqual(loaded.map(item=>item.collection),['tasks']);
    assert.equal(journal.state.events.length,2000);
    assert.deepEqual(loaded.map(item=>item.collection),['tasks','events']);
    assert.equal(journal.state.events[1999].value,1999);
    // Replacing an untouched cold collection must still delete its old rows.
    journal.begin();journal.state.artifacts=[{id:'replacement',value:1}];disk.save(journal.state,journal);journal.commit();
    assert.deepEqual(loaded.map(item=>item.collection),['tasks','events','artifacts']);
    const reopened=disk.load();
    assert.deepEqual(reopened.artifacts,[{id:'replacement',value:1}]);
    assert.equal(reopened.communicationEvents.length,2000);assert.equal(reopened.tasks[0].title,'After');
  } finally {disk.close();rmSync(root,{recursive:true,force:true});}
});

test('entity journal rolls back nested edits, truncation, unshift and collection replacement without breaking held references', () => {
  const journal = createStateJournal({rows:[{id:'a',nested:{value:1}},{id:'b',nested:{value:2}}],settings:{enabled:true}});
  const {state}=journal, held=state.rows[0];
  const before=copyState(state);
  assert.equal(journal.get('rows','a'),held);
  journal.begin(); held.nested.value=3; state.rows.unshift({id:'c'});
  assert.equal(journal.get('rows','c').id,'c');
  assert.equal(journal.select('rows','id','a')[0].nested.value,3);
  state.rows.length=1; state.settings.enabled=false; state.rows=state.rows.filter(row=>row.id!=='c');
  journal.rollback(); assert.deepEqual(copyState(state),before); assert.equal(held.nested.value,1);
  assert.equal(journal.get('rows','b').nested.value,2);
});

test('incremental saves write only changed entities, keep transaction rollback, and reopen complete history', () => {
  const root=mkdtempSync(join(tmpdir(),'af-entity-journal-')), path=join(root,'state.sqlite');
  let persistence=createSqlitePersistence(path), db;
  try {
    const journal=createStateJournal({tasks:[{id:'t',title:'Original'}],events:Array.from({length:1000},(_,i)=>({id:`e${i}`,message:'history'}))});
    persistence.save(journal.state); journal.commit();
    db=new DatabaseSync(path); db.exec("CREATE TABLE writes(kind TEXT); CREATE TRIGGER touched AFTER UPDATE ON workspace_entities BEGIN INSERT INTO writes VALUES('entity'); END;");
    journal.begin(); journal.state.events.push({id:'new',message:'one event'}); persistence.save(journal.state,journal); journal.commit();
    assert.equal(db.prepare('SELECT count(*) n FROM writes').get().n,0);
    assert.equal(db.prepare('SELECT count(*) n FROM workspace_event_rows').get().n,1001);
    db.exec("CREATE TRIGGER fail_save BEFORE UPDATE ON workspace_snapshots BEGIN SELECT RAISE(ABORT,'failure'); END;");
    journal.begin(); journal.state.tasks[0].title='must rollback'; journal.state.events.push({id:'failed'});
    assert.throws(()=>persistence.save(journal.state,journal),/failure/); journal.rollback();
    assert.equal(journal.state.tasks[0].title,'Original'); assert.equal(journal.state.events.length,1001);
    db.exec('DROP TRIGGER fail_save');
    journal.begin(); journal.state.tasks[0].title='Saved'; persistence.save(journal.state,journal); journal.commit();
    assert.equal(db.prepare('SELECT count(*) n FROM writes').get().n,1);
    persistence.close(); persistence=createSqlitePersistence(path);
    assert.deepEqual(persistence.load(),copyState(journal.state));
  } finally {persistence.close();db?.close();rmSync(root,{recursive:true,force:true});}
});

test('lazy entities preserve held identity, rollback and secondary indexes after eviction and restart',()=>{
  const root=mkdtempSync(join(tmpdir(),'af-lazy-')),path=join(root,'db.sqlite'),disk=createSqlitePersistence(path);
  try {
    disk.save({rows:Array.from({length:700},(_,i)=>({id:'r'+i,group:i%2,value:i})),events:[]});
    const journal=createStateJournal(disk.load({lazy:true})),held=journal.get('rows','r0');
    for(let i=1;i<700;i++)journal.get('rows','r'+i);
    journal.begin();held.group=3;disk.save(journal.state,journal);journal.commit();
    assert.equal(journal.get('rows','r0'),held);assert.equal(journal.select('rows','group',3)[0],held);
    journal.begin();held.group=4;journal.state.rows.splice(1,1);journal.rollback();
    assert.equal(journal.select('rows','group',3)[0].id,'r0');assert.equal(journal.get('rows','r1').value,1);
    assert.equal(disk.load().rows[0].group,3);
  } finally {disk.close();rmSync(root,{recursive:true,force:true});}
});

for (const edit of [false,true]) test(`snapshot-backed collections are fully materialized with ${edit?'partial edits':'a clean journal'}`, () => {
  const root=mkdtempSync(join(tmpdir(),'af-snapshot-materialization-')),path=join(root,'db.sqlite');
  let disk=createSqlitePersistence(path);
  const db=new DatabaseSync(path);
  try {
    const initial={settings:{installationId:'existing'},tasks:[{id:'t1',title:'untouched'},{id:'t2',title:'edited'}],events:[{id:'e1'},{id:'e2'}],empty:[],extensionCatalog:[{id:'plugin1',kind:'plugin',name:'Installed',createdAt:'2026-01-01T00:00:00Z'}]};
    db.prepare('INSERT INTO workspace_snapshots VALUES(1,?,?)').run(JSON.stringify(initial),'2026-01-01T00:00:00Z');
    const journal=createStateJournal(disk.load({lazy:true}));
    journal.begin();
    if(edit){journal.state.tasks[1].title='saved';journal.state.events[1].message='saved';}
    db.exec("CREATE TRIGGER reject_initial_save BEFORE UPDATE ON workspace_snapshots BEGIN SELECT RAISE(ABORT,'initial write failed'); END");
    assert.throws(()=>disk.save(journal.state,journal),/initial write failed/);
    assert.equal(db.prepare('SELECT count(*) n FROM workspace_entity_collections').get().n,0);
    assert.equal(db.prepare('SELECT count(*) n FROM workspace_event_collections').get().n,0);
    assert.deepEqual(JSON.parse(db.prepare('SELECT state_json FROM workspace_snapshots').get().state_json),initial);
    db.exec('DROP TRIGGER reject_initial_save');
    disk.save(journal.state,journal);journal.commit();
    const expected=copyState(journal.state);
    assert.equal(db.prepare("SELECT count(*) n FROM workspace_entities WHERE collection='tasks'").get().n,2);
    assert.equal(db.prepare('SELECT count(*) n FROM workspace_event_rows').get().n,2);
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name='extension_catalog'").get(),undefined);
    disk.close();disk=createSqlitePersistence(path);
    assert.deepEqual(disk.load(),expected);
    const reopened=createStateJournal(disk.load({lazy:true}));
    reopened.begin();reopened.state.tasks[1].title='next';disk.save(reopened.state,reopened);reopened.commit();
    assert.deepEqual(disk.load().tasks,[{id:'t1',title:'untouched'},{id:'t2',title:'next'}]);
  } finally {disk.close();db.close();rmSync(root,{recursive:true,force:true});}
});

test('an existing installation retains list/detail parity and frozen run state on first indexed startup',async()=>{
  const {createStore}=await import('../server/store.mjs');
  const root=mkdtempSync(join(tmpdir(),'af-existing-install-')),path=join(root,'db.sqlite');
  let store=createStore({databasePath:path,workspaceRoot:join(root,'work')});
  try {
    const task=store.createTask({managerAgentId:'system_project_manager',title:'Existing task',objective:'Preserve this task',memberAgentIds:['system_project_manager']});
    const run=store.createRun(task.id);store.pauseRun(run.id);
    const expected=store.snapshot();store.close();store=null;
    // Same current domain state, stored before the SQL entity read model existed.
    const db=new DatabaseSync(path);
    try {
      db.prepare('UPDATE workspace_snapshots SET state_json=? WHERE id=1').run(JSON.stringify(expected));
      db.exec('DELETE FROM workspace_entities; DELETE FROM workspace_entity_collections;');
    } finally {db.close();}
    for(let i=0;i<2;i++){
      store=createStore({databasePath:path,workspaceRoot:join(root,'work')});
      assert.equal(store.queryDirectory('tasks').total,1);
      assert.equal(store.queryDirectory('tasks').items[0].id,task.id);
      assert.equal(store.getDirectoryItem('tasks',task.id).objective,task.objective);
      assert.deepEqual(store.getRun(run.id),expected.runs[0]);
      assert.deepEqual(store.snapshot().messages,expected.messages);
      assert.deepEqual(store.snapshot().dispatches,expected.dispatches);
      assert.equal(store.listAgents().length,expected.agents.length);
      store.close();store=null;
    }
  } finally {store?.close();rmSync(root,{recursive:true,force:true});}
});

test('compact collaboration pages preserve answered questions, delivery links and human acceptance without downloading history',async()=>{
  const {createStore}=await import('../server/store.mjs'),{collaborationRecords}=await import('../client/console-projections.mjs');
  const root=mkdtempSync(join(tmpdir(),'af-collaboration-pages-')),path=join(root,'db.sqlite');
  let store=createStore({databasePath:path,workspaceRoot:join(root,'work')});
  try {
    const task=store.createTask({managerAgentId:'system_project_manager',title:'分页',objective:'目标',memberAgentIds:['system_project_manager']}),run=store.createRun(task.id);
    const first=store.getRunCollaboration(run.id,{limit:1}), creation=collaborationRecords(first.workspace)[0];
    assert.deepEqual([first.total,first.hasMore,creation.from,creation.to,creation.title,creation.content],[1,false,'你',run.manager.name,'创建任务',task.objective]);
    assert.equal(store.getRunCollaboration(run.id,{before:first.nextBefore}).selected.length,0);
    const state=store.snapshot(),manager=run.manager;
    state.messages=Array.from({length:95},(_,i)=>({id:`message-${String(i).padStart(3,'0')}`,runId:run.id,createdAt:new Date(1700000000000+i*1000).toISOString(),kind:'handoff',sender:{id:manager.id,name:manager.name,type:'agent'},recipient:{id:'other',name:'other',type:'agent'},content:'body '+i}));
    Object.assign(state.messages[0],{kind:'clarification_question',recipient:{id:'human_operator',name:'你',type:'human'}});
    Object.assign(state.messages[94],{kind:'clarification_answer',replyToMessageId:state.messages[0].id,sender:{type:'human',name:'你'}});
    Object.assign(state.messages[93],{kind:'manager_decision',traceId:'trace-final',recipient:{type:'team'}});
    state.traces=[{id:'trace-final',runId:run.id,agentId:manager.id,status:'completed',inputMessageId:'prompt-final'}];
    state.dispatches=[{id:'dispatch',runId:run.id,sourceMessageId:state.messages[30].id,recipientAgentId:manager.id,status:'done',purpose:'manager',traceIds:['trace-final']}];
    state.events=[{id:'accepted',runId:run.id,type:'run.awaiting_acceptance',timestamp:state.messages[93].createdAt,data:{acceptanceRequest:{traceId:'trace-final'}}}];
    store.close();const disk=createSqlitePersistence(path);disk.save(state);disk.close();store=createStore({databasePath:path,workspaceRoot:join(root,'work')});
    const full=collaborationRecords(store.getRunWorkspace(run.id));
    const seen=[];let before=null;
    do {
      const page=store.getRunCollaboration(run.id,{before,limit:10});
      assert.ok(page.workspace.messages.length<=12);assert.ok(page.workspace.traces.length<=1);
      const selected=new Set(page.selected),records=collaborationRecords(page.workspace).filter(r=>selected.has(r.id));
      assert.deepEqual(records,full.filter(r=>selected.has(r.id)));
      seen.push(...page.selected);before=page.hasMore?page.nextBefore:null;
    }while(before);
    const exactPage=store.getRunCollaboration(run.id,{limit:95});
    assert.equal(exactPage.selected.length,95);assert.equal(exactPage.hasMore,true);
    const oldest=store.getRunCollaboration(run.id,{before:exactPage.nextBefore,limit:1});
    assert.deepEqual(oldest.selected,[creation.id]);assert.equal(oldest.hasMore,false);
    assert.equal(new Set(seen).size,96);assert.equal(seen.length,96);
    assert.equal(full[0].interactionKind,"task_created");assert.equal(full[0].content,task.objective);
    const human=store.getRunCollaboration(run.id,{human:true});assert.deepEqual(human.selected,full.filter(r=>r.human).map(r=>r.id));
    assert.equal(store.getRunSummary(run.id).messages.length,0);assert.equal(store.getRunSummary(run.id).run.traceCount,1);
    assert.throws(()=>store.getRunCollaboration(run.id,{before:'foreign'}),/游标/);
  } finally {store.close();rmSync(root,{recursive:true,force:true});}
});

test('configuration directories page newest created first; tasks keep latest activity first',async()=>{
  const {createStore}=await import('../server/store.mjs');
  const root=mkdtempSync(join(tmpdir(),'af-directory-order-'));
  const store=createStore({databasePath:join(root,'db.sqlite'),workspaceRoot:join(root,'work')});
  try {
    const agents=Array.from({length:23},(_,index)=>store.createAgent({name:`顺序员工${index+1}`}).id);
    const roles=['甲','乙','丙'].map(name=>store.createRole({name:'顺序角色'+name,prompt:'fixture'}).id);
    const teams=['甲','乙','丙'].map(name=>store.createTeam({name:'顺序团队'+name,memberAgentIds:[agents[0]]}).id);
    const workflows=['甲','乙','丙'].map(name=>store.createWorkflowTemplate({name:'顺序流程'+name,nodes:[{id:'work',title:'工作'}]}).id);
    const order=name=>store.queryDirectory(name,{pageSize:100}).items.map(item=>item.id);
    for(const [name,created] of Object.entries({agents,roles,teams,workflowTemplates:workflows})) {
      const ids=order(name);
      console.log(`${name}: ${ids.slice(0,4).join(',')} … (${ids.length})`);
      assert.deepEqual(ids.slice(0,created.length),[...created].reverse(),`${name}: newest created first, built-in items after`);
      // Default pages of 20 continue exactly where the previous page ended.
      const pages=[];for(let page=1;page<=store.queryDirectory(name).totalPages;page++)pages.push(...store.queryDirectory(name,{page}).items.map(item=>item.id));
      assert.deepEqual(pages,ids,`${name}: 20-item pages concatenate to the full order`);
    }
    assert.equal(store.queryDirectory('agents').pageSize,20);assert.equal(store.queryDirectory('agents').items.length,20);
    // Editing keeps a configuration record in place: order is by creation.
    store.updateRole(roles[0],{name:'顺序角色甲（已编辑）',prompt:'edited'});
    assert.deepEqual(order('roles').slice(0,3),[...roles].reverse());
    // Tasks remain ordered by latest activity: editing the older draft moves it first.
    const older=store.createTask({managerAgentId:agents[0],title:'较早任务',objective:'fixture',memberAgentIds:[agents[0]]});
    await new Promise(resolve=>setTimeout(resolve,5));
    const newer=store.createTask({managerAgentId:agents[0],title:'较新任务',objective:'fixture',memberAgentIds:[agents[0]]});
    assert.deepEqual(order('tasks').slice(0,2),[newer.id,older.id]);
    await new Promise(resolve=>setTimeout(resolve,5));
    store.updateTask(older.id,{title:'较早任务（刚编辑）'});
    assert.deepEqual(order('tasks').slice(0,2),[older.id,newer.id],'tasks follow updatedAt, not creation');
    const pinned = store.setTaskPinned(newer.id,true);
    assert.ok(pinned.pinnedAt);
    assert.equal(store.setTaskPinned(newer.id,true).pinnedAt,pinned.pinnedAt);
    assert.equal(store.queryDirectory('tasks',{pageSize:1}).items[0].id,newer.id);
    assert.equal(store.queryDirectory('tasks',{pageSize:1,page:2}).items[0].id,older.id);
    store.setTaskPinned(newer.id,false);
    assert.equal(store.queryDirectory('tasks',{pageSize:1}).items[0].id,older.id);
  } finally {store.close();rmSync(root,{recursive:true,force:true});}
});

test('employee team filters deduplicate and compose before counting and pagination',async()=>{
  const {createStore}=await import('../server/store.mjs');
  const root=mkdtempSync(join(tmpdir(),'af-agent-team-filter-'));
  const store=createStore({databasePath:join(root,'db.sqlite'),workspaceRoot:join(root,'work')});
  try {
    const role=store.createRole({name:'复核角色',prompt:'fixture'});
    const members=Array.from({length:23},(_,index)=>store.createAgent({name:`成员 ${String(index).padStart(2,'0')}`,roleIds:index%2===0?[role.id]:[],status:index===0?'inactive':'active'}));
    const inactiveOnly=store.createAgent({name:'仅停用团队成员',status:'inactive'});
    store.createAgent({name:'独立员工'});
    const team=store.createTeam({name:'跨页团队',memberAgentIds:members.map(agent=>agent.id)});
    const second=store.createTeam({name:'联合团队',memberAgentIds:members.slice(0,2).map(agent=>agent.id)});
    const inactive=store.createTeam({name:'停用团队',memberAgentIds:[members[0].id,inactiveOnly.id],status:'inactive'});
    const all=store.queryDirectory('agents',{pageSize:100}).items;
    const idsFor=teamId=>all.filter(agent=>store.listTeams().find(item=>item.id===teamId)?.memberAgentIds.includes(agent.id)).map(agent=>agent.id);
    const first=store.queryDirectory('agents',{team:team.id}),secondPage=store.queryDirectory('agents',{team:team.id,page:2});
    assert.equal(first.total,23);assert.equal(first.totalPages,2);assert.equal(first.items.length,20);assert.equal(secondPage.items.length,3);
    const paged=[...first.items,...secondPage.items].map(agent=>agent.id);
    assert.equal(new Set(paged).size,23);assert.deepEqual(paged,idsFor(team.id),'all matches are counted before stable pages');
    const joint=store.queryDirectory('agents',{team:second.id,pageSize:100}).items.map(agent=>agent.id);
    assert.deepEqual(joint,idsFor(second.id));assert.equal(new Set(joint).size,joint.length,'membership in another team never duplicates a row');
    assert.deepEqual(store.queryDirectory('agents',{team:inactive.id,pageSize:100}).items.map(agent=>agent.id),idsFor(inactive.id),'inactive teams remain real memberships');
    const noTeam=()=>all.filter(agent=>!store.listTeams().some(item=>item.memberAgentIds.includes(agent.id))).map(agent=>agent.id);
    assert.deepEqual(store.queryDirectory('agents',{team:'none',pageSize:100}).items.map(agent=>agent.id),noTeam());
    const combined=store.queryDirectory('agents',{team:team.id,role:role.id,search:'成员 0',status:'active',pageSize:100});
    const expected=all.filter(agent=>idsFor(team.id).includes(agent.id)&&agent.roleIds.includes(role.id)&&agent.status==='active'&&agent.name.includes('成员 0')).map(agent=>agent.id);
    assert.deepEqual(combined.items.map(agent=>agent.id),expected);assert.equal(combined.total,expected.length);
    store.deleteTeam(inactive.id);
    assert.deepEqual(store.queryDirectory('agents',{team:'none',pageSize:100}).items.map(agent=>agent.id),noTeam(),'deleted teams stop contributing membership');
  } finally {store.close();rmSync(root,{recursive:true,force:true});}
});

test('grouped task statuses filter before pagination and preserve exact queries', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-task-status-'));
  const disk = createSqlitePersistence(join(root, 'db.sqlite'));
  try {
    const statuses = ['planning', 'running', 'review', 'failed', 'blocked', 'paused'];
    disk.save({tasks: statuses.map(status => ({id: status, status}))});
    for (const [status, expected] of [
      ['active', ['planning', 'review', 'running']],
      ['interrupted', ['blocked', 'failed']],
      ['running', ['running']],
      ['paused', ['paused']],
    ]) {
      const ids = [];
      for (let page = 1; page <= expected.length; page++) {
        const result = disk.queryEntities('tasks', {status, page, pageSize: 1});
        assert.equal(result.total, expected.length);
        ids.push(...result.items);
      }
      assert.deepEqual(ids, expected);
    }
  } finally {
    disk.close();
    rmSync(root, {recursive: true, force: true});
  }
});
