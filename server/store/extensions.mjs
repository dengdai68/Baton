import { RUNTIME_IDS } from "../../client/runtime-providers.mjs";
import { runtime } from "./inputs.mjs";
import { clone, humanMember, now, text } from "./shared.mjs";
import { dirname, resolve } from "node:path";

// Manage the extension catalog and replace active employee and role bindings.
export function extensionCommands({ addEvent, persistence, runtimeWithManifest, save, state, validateRoleExtensions }) {
  return {
    registerExtensions(entries) {
      return this.transaction(() => {
        for (const entry of entries) {
          if (
            !["plugin", "mcp"].includes(entry.kind) || !/^[0-9a-f-]{36}$/.test(entry.id || "") || !entry.name ||
            !Array.isArray(entry.providers) || !entry.createdAt
          ) throw new Error("扩展目录元信息无效");
          if (
            this.isExtensionRemoved(entry.kind, entry.id) || state.extensionCatalog.some((item) => item.id === entry.id)
          ) throw new Error("扩展版本已登记或已删除");
          const fields = [
            "id",
            "kind",
            "name",
            "description",
            "createdAt",
            "providers",
            "compatibility",
            "source",
            "version",
            "components",
            "warnings",
          ];
          state.extensionCatalog.push({
            ...clone(Object.fromEntries(
              fields.filter((key) => entry[key] !== undefined).map((key) => [key, entry[key]]),
            )),
            deletedAt: null,
          });
        }
      });
    },

    hasRoleRuntimeBinding(roleId, provider) {
      return Boolean(state.roles.find((role) => role.id === roleId)?.extensionBindings?.[provider]);
    },

    ensureRoleRuntimeBinding(roleId, provider, selection, binding) {
      const role = state.roles.find((item) => item.id === roleId);
      if (!role) throw new Error("绑定的角色不存在");
      if (JSON.stringify(role.extensionSelection) !== JSON.stringify(selection)) {
        throw new Error("角色扩展选择已变化，请重新提交");
      }
      if (role.extensionBindings?.[provider]) return;
      if (!RUNTIME_IDS.includes(provider)) throw new Error("角色 Runtime 无效");
      const checked = validateRoleExtensions({
        extensionSelection: selection,
        extensionBindings: { [provider]: binding },
      });
      (role.extensionBindings ||= {})[provider] = checked.extensionBindings[provider];
      save();
    },

    refreshExtensionCompatibility(kind, extensionId, metadata) {
      const entry = state.extensionCatalog.find((item) =>
        item.kind === kind && item.id === extensionId && !item.deletedAt
      );
      if (!entry) throw new Error("扩展未安装或已删除");
      if (
        metadata.id !== extensionId || !Array.isArray(metadata.providers) ||
        metadata.providers.some((provider) => !RUNTIME_IDS.includes(provider))
      ) throw new Error("扩展兼容性摘要无效");
      for (const key of ["providers", "compatibility", "components", "warnings"]) {
        if (metadata[key] !== undefined) entry[key] = clone(metadata[key]);
      }
      save();
      return clone(entry);
    },

    getExtension(kind, extensionId) {
      return clone(
        state.extensionCatalog.find((item) => item.kind === kind && item.id === extensionId && !item.deletedAt) || null,
      );
    },

    listExtensions(kind) {
      return clone(state.extensionCatalog.filter((item) => (!kind || item.kind === kind) && !item.deletedAt));
    },

    queryExtensions(kind, input = {}) {
      if (
        !["all", "unused"].includes(input.usage ?? "all") || !["plugin", "mcp"].includes(kind) ||
        typeof (input.search ?? "") !== "string" || (input.search || "").length > 200 ||
        !Number.isSafeInteger(input.page ?? 1) || (input.page ?? 1) < 1
      ) throw new Error("目录查询参数无效");
      const key = kind === "plugin" ? "pluginIds" : "mcpIds";
      const excludeIds = input.usage === "unused"
        ? [
          ...new Set([
            ...state.agents.filter((agent) => agent.status !== "deleted").flatMap((agent) =>
              agent.runtime?.extensionSelection?.[key] || []
            ),
            ...state.roles.flatMap((role) => role.extensionSelection?.[key] || []),
          ]),
        ]
        : [];
      return persistence.queryExtensions(kind, { search: input.search || "", page: input.page ?? 1, excludeIds });
    },

    isExtensionRemoved(kind, extensionId) {
      return state.extensionRemovals.some((item) => item.kind === kind && item.id === extensionId);
    },

    replaceRoleExtensions(replacements, bindings = []) {
      const users = state.roles.filter((role) =>
        replacements.some((item) =>
          role.extensionSelection?.[(item.kind || "plugin") === "plugin" ? "pluginIds" : "mcpIds"]?.includes(
            item.previousId,
          )
        )
      );
      if (
        bindings.length !== users.length ||
        users.some((role) =>
          !bindings.some((binding) =>
            binding.roleId === role.id &&
            JSON.stringify(binding.previousSelection) === JSON.stringify(role.extensionSelection)
          )
        )
      ) throw new Error("角色扩展配置已变化，请重试");
      for (const binding of bindings) this.updateRole(binding.roleId, binding);
    },

    replacePluginExtensions(replacements, bindings, roleBindings = []) {
      return this.transaction(() => {
        this.replaceRoleExtensions(replacements, roleBindings);
        const ids = replacements.map((item) => item.previousId);
        if (
          !ids.length || new Set(ids).size !== ids.length ||
          replacements.some((item) =>
            this.isExtensionRemoved("plugin", item.previousId) || !item.id || item.id === item.previousId
          )
        ) throw new Error("插件配置已变化，请重新检查");
        const users = state.agents.filter((item) =>
          item.status !== "deleted" && item.runtime?.extensionSelection?.pluginIds?.some((id) => ids.includes(id))
        );
        if (
          bindings.length !== users.length ||
          users.some((item) =>
            !bindings.some((binding) =>
              binding.agentId === item.id && JSON.stringify(binding.previousRuntime) === JSON.stringify(item.runtime)
            )
          )
        ) throw new Error("员工配置已变化，本次插件更新未应用");
        for (const binding of bindings) this.updateAgent(binding.agentId, { runtime: binding.runtime });
        const actor = { type: "system", id: "plugin-updater", name: "插件更新" };
        for (const item of replacements) {
          this.removeExtension({ kind: "plugin", id: item.previousId, name: item.name }, actor);
        }
        const employees = users.map(({ id, name }) => ({ id, name }));
        addEvent({
          type: "configuration.plugins_updated",
          actor,
          message: "插件已更新；当前员工使用新版本，冻结历史保持不变",
          data: { plugins: replacements.map(({ id, previousId, name }) => ({ id, previousId, name })), employees },
        });
        return { plugins: replacements.map(({ id, previousId, name }) => ({ id, previousId, name })), employees };
      });
    },

    planExtensionImport(candidates, current) {
      const origin = (item) => item.source?.origin?.url || item.source?.url;
      const identity = (item) => JSON.stringify([item.kind, item.kind === "plugin" ? origin(item) : null, item.name]);
      if (new Set(candidates.map(identity)).size !== candidates.length) {
        throw new Error("本批次包含重复安装名称，请调整名称后重新导入");
      }
      const candidateIds = new Set(candidates.map((item) => item.id));
      const active = current.filter((item) =>
        !candidateIds.has(item.id) && !this.isExtensionRemoved(item.kind, item.id)
      );
      const replacements = candidates.flatMap((next) =>
        active.filter((old) => identity(old) === identity(next)).map((old) => ({
          kind: next.kind,
          id: next.id,
          previousId: old.id,
          name: next.name,
        }))
      );
      const maps = Object.fromEntries(
        ["plugin", "mcp"].map((kind) => [
          kind,
          new Map(replacements.filter((item) => item.kind === kind).map((item) => [item.previousId, item.id])),
        ]),
      );
      const users = this.listAgents().filter((item) =>
        ["plugin", "mcp"].some((kind) =>
          item.runtime?.extensionSelection?.[kind === "plugin" ? "pluginIds" : "mcpIds"]?.some((id) =>
            maps[kind].has(id)
          )
        )
      );
      const bindings = users.map((item) => ({
        agentId: item.id,
        previousRuntime: item.runtime,
        selection: Object.fromEntries(["plugin", "mcp"].map((kind) => {
          const key = kind === "plugin" ? "pluginIds" : "mcpIds";
          return [key, [...new Set(item.runtime.extensionSelection[key].map((id) => maps[kind].get(id) || id))]];
        })),
      }));
      return { replacements, bindings };
    },

    replaceImportedExtensions(replacements, bindings, roleBindings = []) {
      return this.transaction(() => {
        this.replaceRoleExtensions(replacements, roleBindings);
        const keys = replacements.map((item) => `${item.kind}:${item.previousId}`);
        if (
          new Set(keys).size !== keys.length ||
          replacements.some((item) =>
            !["plugin", "mcp"].includes(item.kind) || !item.id || !item.previousId || item.id === item.previousId ||
            this.isExtensionRemoved(item.kind, item.previousId) || this.isExtensionRemoved(item.kind, item.id)
          )
        ) throw new Error("扩展配置已变化，请重新导入");
        const users = state.agents.filter((item) =>
          item.status !== "deleted" &&
          replacements.some((next) =>
            item.runtime?.extensionSelection?.[next.kind === "plugin" ? "pluginIds" : "mcpIds"]?.includes(
              next.previousId,
            )
          )
        );
        if (
          bindings.length !== users.length || new Set(bindings.map((item) => item.agentId)).size !== bindings.length ||
          users.some((item) =>
            !bindings.some((binding) =>
              binding.agentId === item.id && JSON.stringify(binding.previousRuntime) === JSON.stringify(item.runtime)
            )
          )
        ) throw new Error("员工配置已变化，本次导入未应用");
        for (const binding of bindings) this.updateAgent(binding.agentId, { runtime: binding.runtime });
        for (const item of replacements) {
          this.removeExtension({ kind: item.kind, id: item.previousId, name: item.name });
        }
        const employees = users.map(({ id, name }) => ({ id, name }));
        if (replacements.length) {
          addEvent({
            type: "configuration.extensions_imported",
            actor: humanMember,
            message: "重复导入已覆盖当前扩展并更新员工选择，冻结历史保持不变",
            data: { replacements, employees },
          });
        }
        return { replacements, employees, historyRetained: true };
      });
    },

    replaceMcpExtension(previousId, replacement, bindings, roleBindings = []) {
      return this.transaction(() => {
        this.replaceRoleExtensions([{ kind: "mcp", previousId, id: replacement.id }], roleBindings);
        if (this.isExtensionRemoved("mcp", previousId) || !replacement?.id || replacement.id === previousId) {
          throw new Error("MCP 已变化，请刷新后重新编辑");
        }
        const users = state.agents.filter((item) =>
          item.status !== "deleted" && item.runtime?.extensionSelection?.mcpIds?.includes(previousId)
        );
        if (
          bindings.length !== users.length ||
          users.some((item) =>
            !bindings.some((binding) =>
              binding.agentId === item.id && JSON.stringify(binding.previousRuntime) === JSON.stringify(item.runtime)
            )
          )
        ) throw new Error("员工配置已变化，请刷新后重新编辑 MCP");
        for (const binding of bindings) this.updateAgent(binding.agentId, { runtime: binding.runtime });
        this.removeExtension({ kind: "mcp", id: previousId, name: replacement.name });
        const employees = users.map(({ id, name }) => ({ id, name }));
        addEvent({
          type: "configuration.mcp_updated",
          actor: humanMember,
          message: "人类编辑了 MCP；当前员工使用新版本，冻结历史保持不变",
          data: { previousId, id: replacement.id, name: replacement.name, employees },
        });
        return { ...replacement, previousId, employees, historyRetained: true };
      });
    },

    removeExtension({ kind, id: extensionId, name }, actor = humanMember) {
      if (!["plugin", "mcp"].includes(kind) || typeof extensionId !== "string" || !extensionId) {
        throw new Error("扩展标识无效");
      }
      if (this.isExtensionRemoved(kind, extensionId)) throw new Error("此插件或 MCP 已删除");
      const key = kind === "plugin" ? "pluginIds" : "mcpIds";
      const users = state.agents.filter((item) => item.runtime?.extensionSelection?.[key]?.includes(extensionId));
      const roles = state.roles.filter((item) => item.extensionSelection?.[key]?.includes(extensionId));
      const affected = state.agents.filter((item) =>
        users.includes(item) || item.roleIds.some((id) => roles.some((role) => role.id === id))
      );
      const entry = { kind, id: extensionId, name: text(name, "扩展名称"), removedAt: now() };
      return this.transaction(() => {
        for (const role of state.roles.filter((item) => item.extensionSelection?.[key]?.includes(extensionId))) {
          role.extensionSelection[key] = role.extensionSelection[key].filter((id) => id !== extensionId);
          for (const [provider, binding] of Object.entries(role.extensionBindings || {})) {
            role.extensionBindings[provider] = runtimeWithManifest(
              { ...binding, provider },
              binding.extensionManifest.filter((ref) => ref.id !== extensionId),
            );
          }
        }
        for (const employee of users) {
          const previous = employee.runtime;
          const manifest = previous.extensionManifest.filter((ref) => !(ref.kind === kind && ref.id === extensionId));
          const plugins = manifest.filter((ref) => ref.kind === "plugin");
          employee.runtime = runtime({
            ...previous,
            extensionSelection: {
              ...previous.extensionSelection,
              [key]: previous.extensionSelection[key].filter((id) => id !== extensionId),
            },
            extensionManifest: manifest,
            skillPaths: plugins.flatMap((ref) => ref.skills.map((path) => resolve(dirname(dirname(ref.path)), path))),
            pluginPaths: previous.provider === "claude-code" ? plugins.map((ref) => dirname(dirname(ref.path))) : [],
            mcpConfigPaths: manifest.filter((ref) => ref.kind === "mcp").map((ref) => ref.path),
            pluginSources: [],
          });
          employee.runtime.profileId = previous.profileId;
        }
        state.extensionRemovals.push(entry);
        const catalogEntry = state.extensionCatalog.find((item) => item.id === extensionId && item.kind === kind);
        if (catalogEntry) catalogEntry.deletedAt = entry.removedAt;
        const employees = affected.map(({ id, name }) => ({ id, name }));
        addEvent({
          type: "configuration.extension_deleted",
          actor,
          message: actor.type === "system"
            ? "插件更新退役了原版本"
            : `人类删除了已安装的${kind === "plugin" ? "插件" : "MCP"}`,
          data: { ...entry, employees },
        });
        return {
          deleted: true,
          id: extensionId,
          kind,
          name: entry.name,
          employees,
          roles: roles.map(({ id, name }) => ({ id, name })),
          historyRetained: true,
        };
      });
    },
  };
}
