<div align="center">
  <p><strong>English | <a href="README.zh-CN.md">简体中文</a></strong></p>
  <img src="docs/media/baton-header.png" alt="Baton" width="100%" />
  <h1>One AI team. A memory for each agent.</h1>
  <p>Bring Claude Code, Codex and other agents together on your Mac. Follow handoffs, review files and choose what each agent remembers for next time.</p>
  <p><strong><a href="https://github.com/dengdai68/Baton/releases/latest">Download for macOS</a> &nbsp;·&nbsp; <a href="#quick-start">Quick start</a> &nbsp;·&nbsp; <a href="#teamwork">Teamwork</a> &nbsp;·&nbsp; <a href="#memory">Memory</a></strong></p>
</div>

[![Baton desktop tour showing the project board, employees, task creation, handoffs, lanes, file preview and team chat](docs/media/quickstart.en.gif)](docs/media/quickstart.en.gif)

*21-second tour · Grove Notes sample data · No model calls · Released versions may differ.*

## Teamwork

Suppose the brief for Grove Notes says “pricing undecided,” but the draft promises a free trial. Here’s how the team can catch and fix that mistake.

**Ask the right people in chat.** Try “@Researcher Check the original pricing statement. @Editor Find every sentence about pricing in the draft.” Both can respond. A message from you without a mention goes to everyone in the group. Employees must explicitly mention a teammate to prompt another response. A reply alone won’t start a loop.

**Hand off the work.** Choose a lead and describe the files you need. The lead can ask the researcher to verify the facts, pass the findings to the editor and have a reviewer check the revised draft against the brief. Employees can use different models or share a single runtime.

**Check the result.** Follow the handoffs in **Record**. Open **Files → Changes** to verify that the editor replaced “free trial” with “pricing undecided.” Ask follow-up questions at any point. You decide when to accept an ordinary task.

## Memory

The price might change. The habit of checking it is worth keeping. Try telling the editor in a private chat:

> Please remember this for future release notes. Cite a source for every price and launch date. Flag anything the brief leaves open.

| What matters | Where it belongs | How it helps later |
| --- | --- | --- |
| “Always cite a source for pricing.” | The editor’s general memory | The same editor can recall the preference when writing about another product. |
| “Pricing for this Grove Notes beta is undecided.” | Memory scoped to the task or chat | Only that task or chat can bring this fact back into context. |
| “Who checked the price, and what did they say?” | Task or chat history | Employees can look up the original wording in records they’re allowed to read. |

**Each employee has a separate memory store.** A preference the editor saves won’t automatically reach the reviewer. Put team-wide requirements in the task brief or a shared role instruction.

**Recall happens on your Mac.** Before each model call, Baton combines semantic and keyword search to select up to three relevant memories. Those excerpts travel with the current input to the chosen model.

**You control what stays.** Open an employee’s **Memory** tab to search, correct or delete entries. Changes affect future searches and can’t retract content already sent to a model. See [Employee memory](server/memory/README.md) and [History queries](docs/19-agent-history.md).

## Installation

1. On an **Apple Silicon Mac running macOS 13 or later**, download the DMG from [GitHub Releases](https://github.com/dengdai68/Baton/releases/latest) and drag Baton to Applications. Official macOS releases are signed with Developer ID and notarized by Apple.
2. Create a local administrator on first launch and check the working directory. The desktop app includes the local service.
3. Install and sign in to at least one supported native CLI on the Mac. Check the connection in **Settings → Runtime**. Everyone on your first team can use the same runtime.

Baton supports **Claude Code, Codex, DeepSeek Harness, Cursor, Gemini CLI, Qwen Code, Kimi Code, Pi and OpenCode**. Models, reasoning levels and tool support vary. See [runtime setup](docs/29-runtime-providers.md) and [extension compatibility](docs/26-runtime-plugin-compatibility.md).

> Employees run with your macOS user permissions. Projects organize tasks and working directories hold files. Neither provides sandbox isolation. Model calls may send content to the provider. Subscriptions, API usage and third-party tools are billed separately.

## Quick start

**1. Choose your team.** Under **Employees**, check each employee's responsibilities and runtime. A single employee can manage and complete the whole task. For larger teams, reuse instructions and tools through **Roles** and save groups under **Teams**.

**2. Create a task.** Click **＋** in the top right of **Task center**. Enter a title and description, then add employees or a team. Click a selected employee to make them the manager for this task. A star marks your choice. Both the project and the workflow are optional.

| Employees | New task |
| :---: | :---: |
| [![Employee cards with roles, responsibilities and runtimes](docs/media/employees.en.png)](docs/media/employees.en.png) | [![Select a project, team members, a manager and an optional workflow](docs/media/task-create.en.png)](docs/media/task-create.en.png) |

Paste this into the task description. The brief is self-contained, so you can try it without sharing a repository or uploading any files.

```text
Grove Notes is a local Markdown app for macOS. It supports full-text search,
backlinks and Markdown export. It is in beta. Pricing is undecided.

Write two files in the task working directory.
1. release-note.md should explain the three features in a table and state
   the platform, release stage and pricing status.
2. review.md should compare the draft with the brief and list any omissions,
   unsupported claims or open questions.
If a separate reviewer is available, ask them to check the draft.
Do not describe undecided pricing as a free trial.
```

**3. Follow the work.** Choose **Save draft** to stop here or **Save and start** to call the models. Open **Record** to follow assignments and handoffs, answer questions, or mention multiple employees with `@`. The console icon beside a record opens that execution. You can also open an employee's log from the member list in task details.

**4. Review the files.** In **Files → Current files**, compare `release-note.md` with `review.md`. Did the draft promise a free trial? Open **Changes** and expand a file to inspect the diff. Once a regular task is ready for review, use **Confirm completion** in the app.

| Follow a handoff | Inspect the result |
| :---: | :---: |
| [![The lead assigns research and passes the findings to the editor](docs/media/workspace-collaboration.en.png)](docs/media/workspace-collaboration.en.png) | [![Preview the release notes, feature table and pricing status in Markdown](docs/media/workspace-files.en.png)](docs/media/workspace-files.en.png) |

The [first task tutorial](docs/quickstart.md) includes sample instructions for all four employees. Detailed guides are in Chinese.

### Replay a task in the lanes view

Open **Lanes → Replay**. Each column represents one participant. Read down the page to follow the sequence. Here the editor writes `release-note.md`, the reviewer adds `review.md`, and the lead submits the work for your review.

[![Replay showing assignments, both file writes, handoffs and submission for review](docs/media/task-lanes-replay.en.gif)](docs/media/task-lanes-replay.en.gif)

## Everyday use

### Organize tasks by project

Expand the sidebar at the top left. In **Task center**, click **＋** beside **Projects**. Select a project to see its list or board, then click a task to open details. You can move several tasks at once, browse **All tasks**, or choose **No project**.

| Filter by project | Group by status |
| :---: | :---: |
| [![Expanded sidebar, project list and tasks for Grove Notes](docs/media/task-center.en.png)](docs/media/task-center.en.png) | [![Board view with drafts, work in progress, items awaiting attention and completed tasks](docs/media/project-board.en.png)](docs/media/project-board.en.png) |

### Share files in group chat

Chat privately or use `@` to invite separate answers in a group. Paste images, upload files, or click a relative file link to preview and download it. HTTP and HTTPS links open in your browser.

[![The researcher, editor and reviewer answer questions about features, copy and pricing in a group chat](docs/media/team-chat.en.png)](docs/media/team-chat.en.png)

| Goal | How it works |
| --- | --- |
| Continue with a different model | Changes to an employee's runtime, model or reasoning level take effect on the next turn. If a new session is needed, the employee can consult their prior execution history. [Session handoff](docs/15-employee-runtime-configuration.md) |
| Reuse a process or tool | Define steps and handoffs in **Workflows**. Manage plugins and MCP servers in **Extensions**. Install skills or plugins from [Baton Marketplace](https://github.com/dengdai68/Baton-Marketplace) and assign them to employees or roles. |
| Schedule a weekly report | Choose a schedule, team and workflow in **Automations**. Each run has its own record. [Automation settings](docs/27-automations.md) determine how the next trigger handles the previous result. |
| Recover interrupted work | Inspect the failure in the console, address the cause, then recover the task to retry members who are still in a failed state. Completed work is preserved. |

## Mobile

[Release downloads](https://github.com/dengdai68/Baton/releases) · [Build for iOS and Android](apps/mobile/README.md) · [Workspace and Relay setup](docs/31-workspace-service.md)

- **Connect to your Mac.** Add a workspace address on the phone's login screen. For Relay access, open **Settings → Workspaces → Remote access** on the Mac, configure Relay, then select **Add Phone** and scan the pairing code.
- **Switch workspaces.** Tap the workspace name at the top left of **More**. You can stay signed in to multiple workspaces. The phone verifies a connection before switching and keeps the current selection if it goes offline.
- **Follow up on tasks.** Reply to questions, check files, join chats and stop an employee's active execution. **More** lists Employees, Workflows and Extensions in a single column.

## CLI

Launch the desktop app and sign in. If the `baton` command is missing, check **Settings → CLI**. These commands only read information. Replace the sample project name with one of yours.

```bash
baton agents list
baton tasks projects
baton tasks list --project "Grove Notes" --json
baton tasks list --project none
baton communications list
baton tasks create --help
```

Use `baton tasks collaboration TASK_ID` to read the record or `baton tasks files TASK_ID` to list files. Creating a task saves a draft by default. Add `--start` to run it immediately. See the [CLI guide](docs/21-configuration-cli.md) for the full command set, input fields and scripting examples.

## Run from source

Use Git, npm and Node.js 22.12 or later. Node 24 is recommended.

```bash
git clone https://github.com/dengdai68/Baton.git
cd Baton
npm ci
npm start
```

`npm start` launches Electron and its local service. Run `node cli/main.mjs --help` to use the CLI from source. **Settings → General** lets you choose Simplified Chinese, Traditional Chinese or English.

<a name="仓库目录"></a>

## Repository map

| Directory | Contents |
| --- | --- |
| [apps](apps/README.md) · [web](web/README.md) · [client](client/README.md) | Desktop and mobile apps, web interface and shared client logic |
| [server](server/README.md) · [cli](cli/README.md) | Workspace service, task scheduling and command-line tools |
| [scripts](scripts/README.md) · [tests](tests/README.md) · [ai](ai/README.md) | Build scripts, checks, tests and module registry |
| [.github](.github/AUTOMATION.md) · [.codex](.codex/README.md) · [.interface-design](.interface-design/README.md) | CI, releases, repository workflows and design files |

[Documentation](docs/README.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [Issues](https://github.com/dengdai68/Baton/issues) · [Apache-2.0](LICENSE) · [Third-party notices](NOTICE)
