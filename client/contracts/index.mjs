import { missions } from './missions.mjs';
import { agents } from './agents.mjs';
import { roles } from './roles.mjs';
import { teams } from './teams.mjs';
import { workflows } from './workflows.mjs';
import { tasks } from './tasks.mjs';
import { automations } from './automations.mjs';
import { communications } from './communications.mjs';
import { runtimeProfiles } from './runtime-profiles.mjs';
import { plugins } from './plugins.mjs';
import { mcps } from './mcps.mjs';
import { storage } from './storage.mjs';
import { notifications } from './notifications.mjs';
import { auth } from './auth.mjs';
import { usage } from './usage.mjs';

// Keys follow CLI resource names. The global usage query has no subcommand.
export const contracts = {
  agents, roles, teams, workflows, tasks, missions, automations, communications, runtimes: runtimeProfiles,
  plugins, mcps, storage, notifications, auth, usage: { get: usage }
};
