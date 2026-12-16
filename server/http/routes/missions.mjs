import { missions } from '../../../client/contracts/missions.mjs';
import { sendJson } from '../json.mjs';
import { workingHtmlPreview } from '../html-preview.mjs';
import { ensureMissionDirectory } from '../../mission-scheduler.mjs';

const route = (method, path, contract, handle) => ({
  method,
  path: '/api/missions' + path,
  contract,
  async handler(call) {
    const data = await handle(call, call.app.store, call.params.missionId);
    sendJson(call.response, method === 'POST' ? 201 : 200, data);
    return true;
  },
});
export const missionRoutes = {
  routes: [
    route('GET', '', missions.list, ({ query }, store) => store.listMissions(query)),
    route('POST', '', missions.create, ({ body, app }, store) => {
      const mission = store.createMission(body);
      app.missionScheduler?.tick();
      return { mission };
    }),
    route('GET', '/:missionId', missions.get, (_, store, id) => ({ mission: store.getMission(id) })),
    route('PUT', '/:missionId', missions.update, async ({ app, body }, store, id) => {
      const { document, ...command } = body;
      let path;
      if (document) {
        const m = store.getMission(id);
        if (
          command.action !== 'message' || m.status !== 'active' || !command.content?.trim() || command.content.length > 16000
        ) throw new Error('请为进行中的目标填写资料说明');
        await ensureMissionDirectory(m.workspacePath);
        path = await app.runFiles.addMissionDocument(m, document);
      }
      const mission = store.updateMission(id, command, path);
      app.missionScheduler?.interrupt(id);
      app.missionScheduler?.tick();
      return { mission };
    }),
    route('GET', '/:missionId/files', missions.files, async ({ app, query }, store, id) => {
      const m = store.getMission(id);
      await ensureMissionDirectory(m.workspacePath);
      return app.runFiles.listWorkingDirectory(m, query);
    }),
    route('GET', '/:missionId/file', missions.file, async ({ app, query }, store, id) => {
      const m = store.getMission(id);
      await ensureMissionDirectory(m.workspacePath);
      const read = (path, options) => app.runFiles.readWorkingFile(m, path, options);
      const file = await read(query.path);
      if (file.mediaType === 'text/html' && typeof file.content === 'string') file.htmlPreview = await workingHtmlPreview(file, read);
      if (file.image) {
        file.dataUrl = 'data:' + file.mediaType + ';base64,' + (await read(query.path, { raw: true })).content.toString('base64');
      }
      return file;
    }),
  ],
};
