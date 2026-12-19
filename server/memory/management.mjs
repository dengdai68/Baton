// One request per process so SQLite lock waits and ONNX never block the server.
import {memoryStore} from './store.mjs';

process.umask(0o077);
process.once('message', async ({action, input}) => {
  let store, response;
  try {
    store = memoryStore(process.env.MCP_MEMORY_SQLITE_PATH);
    response = {status:200, body:await store.manage(action, input)};
  } catch (error) {
    // Never return paths, native diagnostics or submitted memory content.
    const message = error.message;
    if (['记忆文本长度无效','不能将凭据写入员工记忆'].includes(message)) {
      response = {status:400,body:{error:message}};
    } else if (message === '找不到有效记忆') {
      response = {status:409,body:{error:'这条记忆已更新、删除或过期，请刷新。'}};
    } else if (message === '已存在相同内容的记忆') {
      response = {status:409,body:{error:message}};
    } else {
      response = {status:503,body:{error:'无法访问员工记忆，请稍后重试。'}};
    }
  } finally {
    store?.close();
  }
  process.send(response, () => process.disconnect());
});
