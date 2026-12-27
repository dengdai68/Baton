// Directory queries, reference data and view-aware bootstrap.
import { $t } from "/client/i18n.mjs";
import { applyPreferences, PREFERENCES_KEY, readPreferences } from "../preferences.mjs";
import { paginate } from "../pagination.mjs";
import { state, session } from "./state.mjs";
import { $, toast } from "./components.mjs";
import { api } from "./api.mjs";
import { refreshInbox } from "./inbox.mjs";
import { readProjects, renderProjects } from "./projects.mjs";
import { taskMatchesChip, taskGroupOrder } from "./tasks.mjs";

/** Wire directory queries, reference data and view-aware bootstrap. */
export function createPageData({ connectEvents, automationUI, render }) {
  let bootstrapPromise;
  let bootstrapView;
  let catalogPromise, catalogAt = 0, catalogVersion, shellAt = 0;

  const directoryResources={tasks:['tasks','tasks'],agents:['agents','agents'],teams:['teams','teams'],roles:['roles','roles'],workflows:['workflow-templates','workflowTemplates']};
  /** Fetch the active directory page and discard superseded requests. */
  async function refreshDirectory({ paint = false, entering = false } = {}) {
    const view=state.currentView, resource=directoryResources[view]; if(!resource)return;
    const archiveView=view==='tasks'&&state.taskChip==='archived';
    const key=archiveView?'archive':view;
    const requestedPage=state.listPages[key]||1;
    const query=new URLSearchParams({page:String(requestedPage)});
    if(view==='tasks') {
      if (!archiveView) {
        query.set('page','1');
        query.set('pageSize','100');
      }
      if (state.taskProject) query.set('project',state.taskProject);
      query.set('search',state.taskSearch.name);
      query.set('status',state.taskSearch.status==='archived'?'all':state.taskSearch.status);
      query.set('workflow',state.taskSearch.workflow);
      query.set('archived',String(archiveView));
    } else query.set('search',$(`#${view}-search`)?.value||'');
    if(view==='agents') {
      query.set('role',$('#agents-role-filter')?.value||'');
      const team=$('#agents-team-filter')?.value||'';
      if(team) query.set('team',team);
    }
    const signature = JSON.stringify([query.toString(),requestedPage,session.dataVersion,
      view==='tasks' ? [session.taskVersion,state.taskChip] : null]);
    const saved = state.directoryPages?.[key];
    const ready = view!=='tasks' || (state.projectDirectory && !state.projectError);
    const freshFor = view==='tasks' ? 30_000 : 300_000;
    if (entering && ready && saved?.signature===signature && Date.now()-saved.loadedAt<freshFor) {
      state[resource[1]]=saved.items;
      if (view==='tasks') state.runs=saved.items.flatMap(task=>task.runs||[]);
      state.directoryStatus[key]={loading:false,error:null};
      return;
    }
    const request=++session.directoryRequest;
    state.directoryStatus ||= {};
    const status=state.directoryStatus[key]={loading:true,error:null};
    if(paint && !entering)render();
    try {
    if (view==='tasks') void readProjects().then(directory=>{
      if (request!==session.directoryRequest || view!==state.currentView) return;
      state.projectDirectory=directory;state.projectError=null;
      if (paint) renderProjects();
    }).catch(error=>{
      if (request!==session.directoryRequest || view!==state.currentView) return;
      state.projectError=error.message;
      if (paint) {renderProjects();toast(error.message,true);}
    });
    let result = await api(`/api/${resource[0]}?${query}`,{pageRead:true});
    if (view === 'tasks') {
      // Read bounded pages of the selected directory filter before applying
      // composite views. Archive reads also refresh unarchived candidates so
      // every status count follows the current project and advanced filters.
      const candidateQuery=new URLSearchParams(query);
      candidateQuery.set('archived','false');
      candidateQuery.set('page','1');
      candidateQuery.set('pageSize','100');
      let candidateResult=archiveView?await api(`/api/tasks?${candidateQuery}`,{pageRead:true}):result;
      const candidates = [...candidateResult.tasks];
      while (candidateResult.page < candidateResult.totalPages) {
        if (request !== session.directoryRequest || view !== state.currentView) return;
        candidateQuery.set('page', String(candidateResult.page + 1));
        candidateResult = await api(`/api/tasks?${candidateQuery}`);
        candidates.push(...candidateResult.tasks);
      }
      if (request !== session.directoryRequest || view !== state.currentView) return;
      state.taskCandidates = candidates;
      if(!archiveView) {
        const page = paginate(candidates.filter(task => taskMatchesChip(task.status, state.taskChip || 'all')).sort((left,right) => taskGroupOrder(left.status) - taskGroupOrder(right.status)),
          requestedPage);
        result = { ...page, tasks: page.items };
      }
    }
    if(request!==session.directoryRequest||view!==state.currentView)return;
    const items=result[resource[1]];
    state.directoryPages ||= {};state.directoryPages[key]={...result,items,signature,loadedAt:Date.now()};state.listPages[key]=result.page;
    // References stay lightweight; full edit data belongs only to the current page.
    state[resource[1]]=items;
    if(view==='tasks')state.runs=items.flatMap(task=>task.runs||[]);
    } catch(error) {
      if(request===session.directoryRequest && view===state.currentView) {
        status.error=error.message;
        if (entering && saved) toast(error.message,true);
      }
      throw error;
    } finally {
      if(request===session.directoryRequest && view===state.currentView){status.loading=false;if(paint)render();}
    }
  }
  /** Debounce a directory read after filter changes. */
  function queryDirectorySoon() {++session.directoryRequest;clearTimeout(session.directoryTimer);session.directoryTimer=setTimeout(()=>refreshDirectory({paint:true}).catch(error=>toast(error.message,
    true)),180);}
  /** Coalesce reference reads without replacing the current directory page. */
  async function loadCatalogReferences() {
    const version=session.dataVersion;
    if(!catalogPromise){const pending=api('/api/catalog-references');catalogPromise=pending;void pending.finally(()=>{if(catalogPromise===pending)catalogPromise=null;}).catch(()=>{});}
    const result=await catalogPromise;
    catalogAt=Date.now();catalogVersion=version;
    state.catalogReferences=result;
    // Reference responses must not replace a directory's already loaded full objects.
    for(const [key,items] of Object.entries(result)) if(Array.isArray(items) && directoryResources[state.currentView]?.[1]!==key)state[key]=items;
    return result;
  }
  /** Load the current view's bootstrap data and repaint while its request is current. */
  async function refresh({ quiet = false, entering = false } = {}) {
    const request=++session.refreshRequest, currentView=state.currentView;
    try {
      const view = ['settings','marketplace','mcp-marketplace','manual'].includes(state.currentView) ? 'connection' : 'shell';
      if (!entering || !state.businessReady || Date.now()-shellAt>=30000) {
        if (!bootstrapPromise || bootstrapView !== view) {
          bootstrapView = view;
          const pending = api(`/api/bootstrap?view=${view}`);
          bootstrapPromise = pending;
          void pending.finally(() => { if (bootstrapPromise === pending) bootstrapPromise = null; }).catch(() => {});
        }
        const result = await bootstrapPromise;
        if(request!==session.refreshRequest || currentView!==state.currentView)return false;
        try {
          const previous = localStorage.getItem("baton.installation");
          if (result.installationId && previous && previous !== result.installationId) { localStorage.removeItem(PREFERENCES_KEY); session.presentationPreferences = readPreferences();
            applyPreferences(document, session.presentationPreferences); }
          if (result.installationId) localStorage.setItem("baton.installation", result.installationId);
        } catch { /* Storage may be unavailable in this container. */ }
        Object.assign(state, result);
        if (view === 'shell') {
          state.navigationNotifications = result;
          state.businessReady = true;
          shellAt = Date.now();
        }
      }
      if (state.businessReady) connectEvents(currentView === 'workspace' ? state.selectedRunId : null);
      const directory=refreshDirectory({paint:true,entering});
      const catalogFresh=entering && catalogVersion===session.dataVersion && Date.now()-catalogAt<300_000;
      if(!catalogFresh && ['tasks','agents','roles','communication','automations','overview'].includes(currentView))void loadCatalogReferences().then(()=>{
        if(request!==session.refreshRequest || currentView!==state.currentView)return;
        render();if(currentView==='automations')automationUI.refreshCatalog();
      }).catch(error=>{if(request===session.refreshRequest && !quiet)toast($t("关联资料读取失败：{0}", [error.message]),true);});
      await directory;
      if(request!==session.refreshRequest || currentView!==state.currentView)return false;
      if(state.currentView==='inbox')await refreshInbox();
      if(currentView==='overview') {
        const overview=await api('/api/overview',{pageRead:true});
        if (request!==session.refreshRequest || currentView!==state.currentView) return false;
        Object.assign(state,overview);
      }
      if (!directoryResources[currentView]) render();
      return true;
    } catch (error) {
      if(request!==session.refreshRequest || currentView!==state.currentView)return false;
      if(currentView==='overview') {state.overviewError=error.message;render();}
      if(directoryResources[currentView]) {
        const key=currentView==='tasks' && state.taskChip==='archived' ? 'archive' : currentView;
        state.directoryStatus ||= {};state.directoryStatus[key]={loading:false,error:error.message};render();
      }
      if (!quiet) toast(error.message, true);
      return false;
    }
  }

  return { directoryResources, refreshDirectory, queryDirectorySoon, loadCatalogReferences, refresh };
}
