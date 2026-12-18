// Directory queries, reference data and view-aware bootstrap.
import { $t } from "/client/i18n.mjs";
import { applyPreferences, PREFERENCES_KEY, readPreferences } from "../preferences.mjs";
import { paginate } from "../pagination.mjs";
import { state, session } from "./state.mjs";
import { $, toast } from "./components.mjs";
import { api } from "./api.mjs";
import { refreshInbox } from "./inbox.mjs";
import { readProjects } from "./projects.mjs";
import { taskMatchesChip, taskGroupOrder, renderTasks } from "./tasks.mjs";

/** Wire directory queries, reference data and view-aware bootstrap. */
export function createPageData({ connectEvents, automationUI, render }) {
  let bootstrapPromise;
  let bootstrapView;
  let catalogPromise;

  const directoryResources={tasks:['tasks','tasks'],agents:['agents','agents'],teams:['teams','teams'],roles:['roles','roles'],workflows:['workflow-templates','workflowTemplates']};
  /** Fetch the active directory page and discard superseded requests. */
  async function refreshDirectory({ paint = false } = {}) {
    const view=state.currentView, resource=directoryResources[view]; if(!resource)return;
    const key=view==='tasks'&&state.taskArchiveView?'archive':view;
    const requestedPage=state.listPages[key]||1;
    const query=new URLSearchParams({page:String(requestedPage)});
    if(view==='tasks') {
      if (!state.taskArchiveView) {
        query.set('page','1');
        query.set('pageSize','100');
        if (state.taskProject) query.set('project',state.taskProject);
      }
      query.set('search',state.taskSearch.name);
      query.set('status',state.taskSearch.status);
      query.set('workflow',state.taskSearch.workflow);
      query.set('archived',String(state.taskArchiveView));
    } else query.set('search',$(`#${view}-search`)?.value||'');
    if(view==='agents')query.set('role',$('#agents-role-filter')?.value||'');
    const request=++session.directoryRequest;
    state.directoryStatus ||= {};
    const status=state.directoryStatus[key]={loading:true,error:null};
    if(paint)render();
    try {
    let [result, directory] = await Promise.all([
      api(`/api/${resource[0]}?${query}`),
      key === 'tasks' ? readProjects() : null
    ]);
    if (view === 'tasks' && !state.taskArchiveView) {
      // Read bounded pages of the selected directory filter before
      // applying composite client views, so counts and pagination never omit matches.
      const candidates = [...result.tasks];
      while (result.page < result.totalPages) {
        if (request !== session.directoryRequest || view !== state.currentView) return;
        query.set('page', String(result.page + 1));
        result = await api(`/api/tasks?${query}`);
        candidates.push(...result.tasks);
      }
      if (request !== session.directoryRequest || view !== state.currentView) return;
      state.projectDirectory = directory;
      state.taskCandidates = candidates;
      const page = paginate(candidates.filter(task => taskMatchesChip(task.status, state.taskChip || 'all')).sort((left,right) => taskGroupOrder(left.status) - taskGroupOrder(right.status)),
        requestedPage);
      result = { ...page, tasks: page.items };
    }
    if(request!==session.directoryRequest||view!==state.currentView)return;
    const items=result[resource[1]];
    state.directoryPages ||= {};state.directoryPages[key]={...result,items};state.listPages[key]=result.page;
    // References stay lightweight; full edit data belongs only to the current page.
    state[resource[1]]=items;
    if(view==='tasks')state.runs=items.flatMap(task=>task.runs||[]);
    } catch(error) {
      if(request===session.directoryRequest && view===state.currentView)status.error=error.message;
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
    if(!catalogPromise){const pending=api('/api/catalog-references');catalogPromise=pending;void pending.finally(()=>{if(catalogPromise===pending)catalogPromise=null;}).catch(()=>{});}
    const result=await catalogPromise;
    state.catalogReferences=result;
    // Reference responses must not replace a directory's already loaded full objects.
    for(const [key,items] of Object.entries(result)) if(Array.isArray(items) && directoryResources[state.currentView]?.[1]!==key)state[key]=items;
    return result;
  }
  /** Load the current view's bootstrap data and repaint while its request is current. */
  async function refresh({ quiet = false } = {}) {
    const request=++session.refreshRequest, currentView=state.currentView;
    try {
      const view = ['settings','marketplace','mcp-marketplace','manual'].includes(state.currentView) ? 'connection' : 'shell';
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
      if (view === 'shell') { state.navigationNotifications = result; state.businessReady = true; }
      if (state.businessReady) connectEvents(currentView === 'workspace' ? state.selectedRunId : null);
      const directory=refreshDirectory({paint:true});
      if(['tasks','agents','roles','communication','automations','overview'].includes(currentView))void loadCatalogReferences().then(()=>{
        if(request!==session.refreshRequest || currentView!==state.currentView)return;
        render();if(currentView==='automations')automationUI.refreshCatalog();
      }).catch(error=>{if(request===session.refreshRequest && !quiet)toast($t("关联资料读取失败：{0}", [error.message]),true);});
      await directory;
      if(request!==session.refreshRequest || currentView!==state.currentView)return false;
      if(state.currentView==='inbox')await refreshInbox();
      if(state.currentView==='overview')Object.assign(state,await api('/api/overview'));
      render();
      return true;
    } catch (error) {
      if(request!==session.refreshRequest || currentView!==state.currentView)return false;
      if(currentView==='tasks') {const key=state.taskArchiveView?'archive':'tasks';state.directoryStatus ||= {};state.directoryStatus[key]={loading:false,error:error.message};renderTasks();}
      if (!quiet) toast(error.message, true);
      return false;
    }
  }

  return { directoryResources, refreshDirectory, queryDirectorySoon, loadCatalogReferences, refresh };
}
