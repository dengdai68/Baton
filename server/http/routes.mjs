// Assemble the resource tables in the order of the original desktop and gateway dispatcher.
import { createRouter } from "./router.mjs";
import { notificationPreferences, pushDevices, notificationSettings, accountDevices, relayAccountRoutes, phoneRoutes } from "./routes/account.mjs";
import { connectionBootstrap, resetRoutes, logRoutes, storageRoutes, healthRoutes } from "./routes/settings.mjs";
import { attachmentRoutes, runFilesRoutes } from "./routes/files.mjs";
import { communicationConsole, communicationRoutes } from "./routes/communications.mjs";
import { summaryRoutes, workflowAndRoleRoutes, agentAndTeamRoutes } from "./routes/directory.mjs";
import { runtimeRoutes } from "./routes/runtime.mjs";
import { automationCollection, automationItems } from "./routes/automations.mjs";
import { checkTaskDeletion, taskRoutes, taskStarts } from "./routes/tasks.mjs";
import { runMembership, runReads, runCommands } from "./routes/runs.mjs";
import { eventRoutes } from "./routes/events.mjs";

import { missionRoutes } from "./routes/missions.mjs";

const groups = [
  notificationPreferences,
  pushDevices,
  notificationSettings,
  accountDevices,
  relayAccountRoutes,
  phoneRoutes,
  connectionBootstrap,
  { before: checkTaskDeletion, routes: [] },
  resetRoutes,
  attachmentRoutes,
  communicationConsole,
  logRoutes,
  communicationRoutes,
  summaryRoutes,
  workflowAndRoleRoutes,
  storageRoutes,
  runtimeRoutes,
  agentAndTeamRoutes,
  missionRoutes,
  automationCollection,
  automationItems,
  taskRoutes,
  runMembership,
  taskStarts,
  runReads,
  runFilesRoutes,
  runCommands,
  eventRoutes,
  healthRoutes
];

export const { dispatch: routeApi, manifest: routeManifest } = createRouter(groups);
