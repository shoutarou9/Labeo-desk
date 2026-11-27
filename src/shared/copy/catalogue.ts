/**
 * Copy catalogue: every user-facing sentence lives here, keyed and per locale (docs/10 §3). Core and app emit codes;
 * this turns them into text. The mapped types below make a missing entry for any failure, sign-in failure or task
 * status a compile error, so new codes can't ship without copy.
 */
import type { Failure } from '../../core/types/task';
import type { SignInFailureReason } from '../../core/types/signin';
import type { TaskStatus } from '../../core/types/task';
import type { TaskGroup } from '../../core/types/task-view';
import type { VendorSignInStatus } from '../../core/types/signin';


type Entries<K extends string> = { readonly [P in K]: string };

export interface Catalogue {
  readonly app: Entries<'name' | 'tagline'>;
  readonly board: Entries<'title' | 'emptyTitle' | 'addProject' | 'projects' | 'noTasksYet' | 'openFolder' | 'openFolderBody' | 'newProject' | 'newProjectBody' | 'projectName' | 'create'>;
  readonly project: Entries<'addTitle' | 'pickFolder' | 'pathLabel' | 'add' | 'added' | 'notFound' | 'notARepo' | 'gitMissing' | 'alreadyAdded'
    | 'badName' | 'parentMissing' | 'exists' | 'mkdirFailed' | 'createGitFailed'>;
  readonly failure: Entries<Failure['kind']>;
  readonly signInFailure: Entries<SignInFailureReason>;
  readonly update: Entries<'available' | 'downloading' | 'ready' | 'restart' | 'checkMenu' | 'aboutMenu' | 'availableMenu' | 'aboutBody' | 'latest' | 'availableBody'
    | 'updateRestart' | 'later' | 'ok' | 'errorTitle' | 'errFolderMissing' | 'errLatestMissing' | 'errLatestInvalid' | 'errInstallerMissing' | 'errHashMismatch' | 'errLaunch'
    | 'section' | 'version' | 'folder' | 'folderHint' | 'change' | 'reset' | 'checkNow' | 'badge' | 'badgeTitle' | 'checking' | 'upToDate' | 'pickFolder'>;
  readonly nav: Entries<'home' | 'tasks' | 'projects' | 'settings' | 'inbox' | 'skip' | 'overview'>;
  readonly common: Entries<'loading' | 'error' | 'tryAgain' | 'cancel' | 'close' | 'back' | 'save' | 'remove' | 'readOnly' | 'readWrite'>;
  readonly crash: Entries<'title' | 'reload' | 'copy' | 'copied' | 'copyFailed'>;
  readonly group: Entries<TaskGroup | 'all'>;
  readonly status: Entries<TaskStatus>;
  readonly tasks: Entries<'title' | 'new' | 'emptyTitle' | 'emptyBody' | 'noMatch' | 'noProjects' | 'filterState' | 'filterProject' | 'allProjects' | 'unread' | 'needsYou' | 'lastActivity' | 'listLabel'>;
  readonly newTask: Entries<'apiKeyNeeded' | 'cliLoginNotAllowed' | 'title' | 'project' | 'agent' | 'taskTitle' | 'taskTitleHint' | 'instruction' | 'instructionHint' | 'rules' | 'noRules' | 'start' | 'saveDraft' | 'cursorNotice' | 'cursorNoShell' | 'claudeNotice' | 'agentUnavailable' | 'needsKey' | 'emptyInstruction' | 'canRunCommands' | 'noCommands' | 'asksLive' | 'noLive'>;
  readonly detail: Entries<'notFound' | 'agent' | 'project' | 'runs' | 'run' | 'live' | 'liveEmpty' | 'liveLoading' | 'jumpToLatest' | 'decisions' | 'result' | 'noChanges' | 'files' | 'diffLoading' | 'diffEmpty' | 'pickFile' | 'agentClaim' | 'folders' | 'usage' | 'cost' | 'branch' | 'resumed' | 'filesChanged' | 'restoreTurn' | 'restoreConfirm' | 'restoreDone' | 'notCheckpointed' | 'showRuns' | 'hideRuns'>;
  readonly controls: Entries<'start' | 'stop' | 'cancel' | 'retry' | 'followUp' | 'followUpHint' | 'send' | 'openFolder' | 'confirmCancel'>;
  readonly decision: Entries<'title' | 'permission' | 'allowOnce' | 'allowTask' | 'deny' | 'question' | 'answer' | 'send' | 'choice' | 'recovery' | 'resume' | 'restart' | 'cancelTask' | 'afterTurn' | 'agentAsks' | 'whyAgent' | 'gone' | 'expired' | 'askAgain' | 'sendFailed' | 'runCommand' | 'writeOutsideTitle' | 'allowAction' | 'showMore' | 'showLess'>;
  readonly keys: Entries<'enter' | 'esc'>;
  readonly devButtons: Entries<'title' | 'hint' | 'label' | 'disabled' | 'loading' | 'icon'>;
  readonly integrations: Entries<'title' | 'intro' | 'githubName' | 'githubDesc' | 'scopeRepo' | 'scopeReadUser' | 'connectedAs' | 'notConnected' | 'connect' | 'disconnect'
    | 'cancel' | 'approveInBrowser' | 'copyCode' | 'connected' | 'tryAgain' | 'permissions' | 'account' | 'revoke' | 'cliDetected' | 'details' | 'errExpired' | 'errDenied'
    | 'errNotConfigured' | 'errStorage' | 'errNetwork' | 'errUnknown' | 'avatarAlt'>;
  readonly settings: Entries<'connected' | 'notConnected' | 'needsAttention' | 'signInRow' | 'methodCli' | 'methodApiKey' | 'methodSignInKey' | 'roleRow' | 'edit' | 'moreActions' | 'changeApiKey' | 'credentialsFootnote' | 'title' | 'agents' | 'general' | 'search' | 'status' | 'account' | 'setKey' | 'changeKey' | 'keySet' | 'keyUnset' | 'keyFromSignIn' | 'keySaveFailed' |'checking' | 'ready' | 'readyShort' | 'notInstalled' | 'unsupported' | 'probeFailed' | 'apiKey' | 'pasteKey' | 'keySaved' | 'removeKey' | 'useCliLogin' | 'useApiKey' | 'usingCliLogin' | 'usingApiKey' | 'cliLoginPending' | 'cliLoginCommand' | 'signIn' | 'signInShort' | 'signedInAs' | 'signedInAsPlan' | 'signedIn' | 'notSignedIn' | 'openLogin' | 'signOut' | 'finishInBrowser' | 'cancelSignIn' | 'projects' | 'themeDesc' | 'noMatch' | 'autoRunReadOnly' | 'autoRunReadOnlyHint' | 'permissionsGroup' | 'usage' | 'usageDesc' | 'viewUsage' | 'usageOpenFailed' | 'viewUsageInOverview' | 'implementationAgent' | 'implementationAgentHint' | 'implementationAgentNone'>;
  readonly signIn: Entries<VendorSignInStatus>;
  readonly notify: Entries<'untitled' | 'decisionTitle' | 'command' | 'tool' | 'question' | 'recovery'
    | 'waitingTitle' | 'waitingBody' | 'reminderTitle' | 'reminderBody' | 'doneTitle' | 'doneBody' | 'noChangesTitle' | 'noChangesBody' | 'failedTitle' | 'recoveredTitle' | 'recoveredBody'
    | 'trayOpen' | 'trayQuit' | 'trayRunning' | 'trayNeedYou' | 'trayIdle' | 'overlay'>;
  readonly inbox: Entries<'title' | 'empty' | 'markRead' | 'markAllRead' | 'unread' | 'loading' | 'unreadCount'>;
  /** Edit mode (Settings only), file rows and the "Review changes" bar. */
  readonly approvals: Entries<'autoEdit' | 'ask' | 'defaultMode' | 'defaultModeHint'
    | 'reviewTitle' | 'undoAll' | 'undoAllConfirm' | 'undo' | 'undone' | 'undoFailed' | 'openDiff' | 'closeDiff' | 'created' | 'deleted' | 'lines'>;
  /** Rev 16: the workspace layout (sidebar, top bar, timeline, composer). */
  /** Chat attachments on the composer and in sent messages. */
  readonly attach: Entries<'button' | 'remove' | 'tooLarge' | 'unsupported' | 'tooMany' | 'failed' | 'drop' | 'preview' | 'open' | 'list' | 'readingPdf' | 'pdfFailed'>;
  readonly browser: Entries<'toggle' | 'panel' | 'back' | 'forward' | 'reload' | 'external' | 'address' | 'resize' | 'quoteEmpty' | 'share' | 'unshare' | 'shareFirst' | 'passwordBlocked' | 'secure' | 'insecure' | 'local' | 'insecureTyping' | 'typeAnyway' | 'menu' | 'clearData' | 'clearDataDesc' | 'cleared' | 'clearFailed' | 'privacy'>;
  /** Default agent role descriptions (Settings → Agents → Roles); an adapter names its key via `defaultRoleKey`. */
  readonly agentRole: Entries<'explainPlan' | 'writeCode'>;
  /** Settings → Agents usage overview (Labeo-tracked runs only). */
  readonly usageView: Entries<'title' | 'rangeLabel' | 'range7d' | 'range1m' | 'range6m' | 'range1y' | 'rangeAll' | 'agentLabel' | 'allAgents' | 'totalTokens' | 'totalCost' | 'runs' | 'avgRun' | 'change' | 'noPrevious' | 'tabsLabel' | 'events' | 'byChat' | 'chats' | 'projects' | 'agent' | 'model' | 'date' | 'mode' | 'tokens' | 'cost' | 'chat' | 'project' | 'lastUsed' | 'modeAuto' | 'modeAsk' | 'unknown' | 'search' | 'noMatch' | 'noRange' | 'pagination' | 'prevPage' | 'nextPage' | 'page' | 'deletedChat' | 'openChat' | 'noProject' | 'sortBy' | 'chart' | 'chartLabel' | 'heatmap' | 'fewer' | 'more' | 'mon' | 'wed' | 'fri' | 'dayTip' | 'dayTipCost' | 'dayTipNone' | 'mostActiveDay' | 'longestStreak' | 'currentStreak' | 'days' | 'dayOne' | 'none' | 'empty' | 'note' | 'chartEmpty' | 'noRuns' | 'viewAgentUsage' | 'loadFailed'>;
  /** The Labeo chat: one chat that hands each request to the agent whose role fits. */
  readonly labeo: Entries<'section' | 'newChat' | 'title' | 'prompt' | 'placeholder' | 'replyPlaceholder' | 'auto' | 'you' | 'handoff' | 'handoffNoReason' | 'byMention' | 'byChip' | 'byChoice' | 'byOnly' | 'byImplementation' | 'reused' | 'running' | 'waiting' | 'done' | 'failed' | 'openChat' | 'chatDeleted' | 'routing' | 'choiceTitle' | 'choiceReason' | 'noticeBusy' | 'noticeNoAgent' | 'noticeFailed' | 'explainTitle' | 'explainWhy' | 'explainSteps' | 'explainWatch' | 'rolesTitle' | 'rolesHint' | 'roleReset' | 'roleSaved' | 'roleMention' | 'roleCustom' | 'roleDefault' | 'delete' | 'sendError' | 'emptyTitle' | 'emptySub' | 'mentionHint' | 'autoDesc' | 'asked' | 'open' | 'childFailed' | 'retry' | 'fallbackNote' | 'fallbackNotInstalled' | 'fallbackNotReady' | 'fallbackUsageLimit' | 'fallbackNotSignedIn' | 'failedOverUsageLimit' | 'failedOverNotSignedIn' | 'failedOverCrashed' | 'blockedUsageLimit' | 'blockedNotSignedIn' | 'openAgentSettings'>;
  /** Teammates: user-defined role chats ("Frontend", "Backend") that can run in parallel in one project. */
  readonly teammate: Entries<'new' | 'newIn' | 'newTitle' | 'editTitle' | 'name' | 'namePlaceholder' | 'role' | 'rolePlaceholder' | 'roleHint' | 'create' | 'save'
    | 'badName' | 'nameTooLong' | 'badRole' | 'editRole' | 'addRole' | 'deleteTitle' | 'deleteBody' | 'running' | 'idle' | 'label' | 'sameFile' | 'sameFileUnknown'>;
  readonly ws: Entries<'sidebar' | 'collapse' | 'expand' | 'resize' | 'search' | 'pickProject' | 'addProject' | 'newTaskHint' | 'newChat' | 'chatPrompt' | 'untitledChat' | 'pinned' | 'active' | 'snoozed' | 'settled' | 'showMore' | 'showLess'
    | 'noActive' | 'noMatch' | 'working' | 'failed' | 'review' | 'snooze' | 'snoozeHour' | 'snoozeTomorrow' | 'snoozeMonday' | 'unsnooze' | 'snoozedUntil' | 'settle' | 'unsettle'
    | 'rename' | 'pin' | 'unpin' | 'markUnread' | 'delete' | 'deleteChat' | 'deleteTitle' | 'deleteConfirm' | 'deleteBody' | 'deleteKeep' | 'actions' | 'more' | 'needsYouIn'
    | 'homeTitle' | 'homeBody' | 'composer' | 'composerPlaceholder' | 'composerFollowUp' | 'composerRunning' | 'composerDecision' | 'composerFailed' | 'composerDraft' | 'composerQueued'
    | 'composerHint' | 'defaultModel' | 'model' | 'thinking' | 'effort' | 'noEffort' | 'effortUnavailable' | 'agentModels' | 'defaultEffort' | 'autoModel' | 'showMoreModels' | 'showFewerModels' | 'otherAgentHint' | 'modelLocked' | 'ranWith' | 'agentDefaultModel' | 'modeAsks' | 'modeFixed' | 'modeNoCommands' | 'options' | 'you' | 'changes' | 'appearance' | 'theme' | 'themeDark' | 'themeLight'
    | 'themeSystem' | 'groupByProject' | 'groupByProjectHint' | 'shortcuts' | 'kNav' | 'kOpen' | 'kNew' | 'kNewHere' | 'kComposer' | 'kNext' | 'kSearch' | 'kSidebar' | 'kHome' | 'kInbox' | 'kSettings' | 'kEscape'
    | 'nothingNeedsYou' | 'titleOptional' | 'closeFolderTitle' | 'closeFolderBody' | 'closeFolderConfirm' | 'closeFolderKeep' | 'rowTitle'>;
}

export const en: Catalogue = {
  app: { name: 'Labeo Desk', tagline: 'Hand work to AI. Keep it yours.' },
  board: {
    title: 'Board',
    emptyTitle: 'Add your first project',
    addProject: 'Add project',
    projects: 'Projects',
    noTasksYet: 'No chats yet.',
    openFolder: 'Open folder',
    openFolderBody: 'Add any folder on this PC.',
    newProject: 'New project',
    newProjectBody: 'Create an empty folder for agents to work in.',
    projectName: 'Project name',
    create: 'Create',
  },
  project: {
    addTitle: 'Add a project',
    pickFolder: 'Choose folder…',
    pathLabel: 'Project folder',
    add: 'Add',
    added: 'Added {name}.',
    notFound: 'That folder doesn’t exist.',
    notARepo: 'That folder can’t be used.',
    gitMissing: 'Git isn’t installed. Install Git for Windows, then try again.',
    alreadyAdded: 'This folder is already open in Labeo.',
    badName: 'Choose a simple folder name without path characters or trailing dots.',
    parentMissing: 'That folder doesn’t exist.',
    exists: 'A folder with that name already exists there.',
    mkdirFailed: 'The folder could not be created.',
    createGitFailed: 'The folder could not be set up.',
  },
  failure: {
    'agent-error': 'The agent stopped with an error.',
    'agent-crashed': 'The agent closed unexpectedly.',
    'agent-unavailable': 'This agent isn’t available on this PC.',
    'auth-required': 'Sign in again or add an API key to continue.',
    'rate-limited': 'The agent hit its rate limit. Labeo will retry.',
    'quota-exhausted': 'Your plan’s usage is used up for now.',
    timeout: 'The run took too long and was stopped.',
    'workspace-error': 'Labeo couldn’t prepare the task folder.',
    'protocol-error': 'Labeo couldn’t understand the agent’s output.',
  },
  signInFailure: {
    'timed-out': 'Sign-in timed out. Try again.',
    'api-key-blocked': 'You signed in, but your team doesn’t allow API keys. Ask a team admin, or paste a key.',
    'verification-failed': 'Cursor gave Labeo a key that didn’t work. Try again.',
    network: 'Labeo couldn’t reach Cursor. Check your connection.',
    'save-failed': 'You signed in, but Labeo couldn’t save the key in Windows Credential Manager, so it wouldn’t last after a restart. Try again.',
    unknown: 'Sign-in didn’t finish. Try again.',
  },
  update: {
    available: 'An update is available.', downloading: 'Downloading the update…', ready: 'Update ready.', restart: 'Restart to update',
    checkMenu: 'Check for Updates…', aboutMenu: 'About Labeo Desk', availableMenu: 'Update Available: v{version}…', aboutBody: 'Labeo Desk v{version}',
    latest: 'You’re on the latest version (v{version}).', availableBody: 'Labeo Desk v{version} is available. Restart and update now?',
    updateRestart: 'Update and Restart', later: 'Later', ok: 'OK', errorTitle: 'Labeo Desk could not update.',
    errFolderMissing: 'The update folder was not found: {path}', errLatestMissing: 'latest.yml was not found in the update folder: {path}',
    errLatestInvalid: 'latest.yml could not be read: {path}', errInstallerMissing: 'The installer named in latest.yml was not found: {path}',
    errHashMismatch: 'The installer does not match the checksum in latest.yml, so it was not run: {path}', errLaunch: 'The installer could not be started. Details are in the app log.',
    section: 'About & Updates', version: 'Version', folder: 'Update folder',
    folderHint: 'Labeo reads latest.yml and the installer from this folder. Nothing is downloaded.', change: 'Change…', reset: 'Use default',
    checkNow: 'Check for Updates', badge: 'Update available', badgeTitle: 'Labeo Desk v{version} is available', checking: 'Checking…', upToDate: 'Up to date',
    pickFolder: 'Choose the update folder',
  },
  nav: { home: 'Home', tasks: 'Chats', projects: 'Projects', settings: 'Settings', inbox: 'Inbox', skip: 'Skip to content', overview: 'Overview' },
  common: { loading: 'Loading…', error: 'Something went wrong. Try again.', tryAgain: 'Try again', cancel: 'Cancel', close: 'Close', back: 'Back', save: 'Save', remove: 'Remove', readOnly: 'Read only', readWrite: 'Read and write' },
  crash: { title: 'Something went wrong.', reload: 'Reload', copy: 'Copy details', copied: 'Copied', copyFailed: 'Could not copy' },
  group: { all: 'All', draft: 'Draft', running: 'Running', 'needs-decision': 'Needs you', waiting: 'Waiting', done: 'Done', failed: 'Failed', cancelled: 'Cancelled' },
  status: {
    draft: 'Draft', proposed: 'Proposed', queued: 'Queued', running: 'Running', 'needs-decision': 'Needs your answer', review: 'Ready to review',
    interrupted: 'Interrupted', done: 'Done', failed: 'Failed', cancelled: 'Cancelled',
  },
  tasks: {
    title: 'Chats', new: 'New chat', emptyTitle: 'No chats yet', emptyBody: 'Ask anything: research, writing, planning or code. Agents work in the project folder, and any file changes can be restored from each turn.',
    noMatch: 'No chats match these filters.', noProjects: 'Add a project first, then start a chat.', filterState: 'State', filterProject: 'Project', allProjects: 'All projects',
    unread: 'New activity', needsYou: 'Needs you', lastActivity: 'Last activity', listLabel: 'Chats, newest activity first',
  },
  newTask: {
    title: 'New chat', project: 'Project', agent: 'Agent', taskTitle: 'Title', taskTitleHint: 'Optional. A short name for the list.',
    instruction: 'What should the agent do?', instructionHint: 'Be specific: the result you want, and where.', rules: 'Rules and skills', noRules: 'No rule sets yet.',
    start: 'Start chat', saveDraft: 'Save draft',
    cursorNotice: 'Cursor can’t ask while it works. It can reach only the project folder and the folders listed here, so add every folder it needs now.',
    cursorNoShell: 'Cursor can’t run commands in this chat.',
    claudeNotice: 'Claude Code asks you before it runs commands or writes outside these folders.',
    agentUnavailable: 'This agent isn’t ready on this PC. Check Settings.', needsKey: 'Add an API key or sign in for this agent in Settings first.', apiKeyNeeded: 'API key needed', cliLoginNotAllowed: 'This build can’t use the agent’s own CLI login yet. Add an API key in Settings.',
    emptyInstruction: 'Write what you want to work on.',
    canRunCommands: 'Commands: asks first, except read-only ones', noCommands: 'Commands: none', asksLive: 'Asks you during the run', noLive: 'Decides nothing during the run',
  },
  detail: {
    notFound: 'This chat doesn’t exist any more.', agent: 'Agent', project: 'Project', runs: 'Runs', run: 'Run {n}', live: 'Live', liveEmpty: 'Nothing has happened yet.',
    liveLoading: 'Loading activity…', jumpToLatest: 'Jump to latest', decisions: 'Waiting for you', result: 'Result', noChanges: 'No files changed.', files: 'Changed files',
    diffLoading: 'Loading diff…', diffEmpty: 'No diff for this file.', pickFile: 'Pick a file to see its changes.',
    agentClaim: 'Agent says', folders: 'Folders', usage: 'Tokens: {input} in, {output} out', cost: 'Cost: ${cost}', branch: 'Branch',
    resumed: 'Your answer started a new run.',
    filesChanged: '{n} files changed', restoreTurn: 'Restore to before this turn', restoreConfirm: 'Restore all files from this turn and later turns? Current changes in those files will be overwritten.', restoreDone: 'Restored {n} files.', notCheckpointed: 'Not checkpointed', showRuns: 'Show run details', hideRuns: 'Hide run details',
  },
  controls: {
    start: 'Start', stop: 'Stop', cancel: 'Cancel chat', retry: 'Retry', followUp: 'Follow up', followUpHint: 'What should the agent change?', send: 'Send',
    openFolder: 'Open folder', confirmCancel: 'Cancel this chat?',
  },
  decision: {
    title: 'Decision', permission: 'The agent asks to {what}.', allowOnce: 'Allow once', allowTask: 'Allow for this chat', deny: 'Deny',
    question: 'The agent asks', answer: 'Your answer', send: 'Send answer',
    choice: 'Choose one',
    recovery: 'Labeo closed while this chat ran.', resume: 'Resume', restart: 'Start over', cancelTask: 'Cancel chat',
    afterTurn: 'The agent ended its turn with this question. Your answer starts a new run that continues where it stopped.',
    agentAsks: 'Asked through Labeo', whyAgent: 'Agent’s reason: {why}', gone: 'This question can’t be answered any more.', expired: 'Expired — the agent stopped waiting for this answer.', askAgain: 'Ask again', sendFailed: 'Couldn’t send your answer. Try again.',
    runCommand: 'Run command?', writeOutsideTitle: 'Write outside the project folder?', allowAction: 'Allow this action?', showMore: 'Show full command', showLess: 'Show less',
  },
  keys: { enter: 'Enter', esc: 'Esc' },
  devButtons: { title: 'Buttons', hint: 'Every variant, size and state of the shared Button. Development builds only.', label: 'Button', disabled: 'Disabled', loading: 'Loading', icon: 'With icon' },
  integrations: {
    title: 'Integrations', intro: 'Connect Labeo to services your agents work with.',
    githubName: 'GitHub', githubDesc: 'Push and pull, create repositories, pull requests and issues.',
    scopeRepo: 'repo: read and write your public and private repositories, pull requests and issues.',
    scopeReadUser: 'read:user: read your profile name and avatar.',
    connectedAs: 'Connected as @{login}', notConnected: 'Not connected', connect: 'Connect', disconnect: 'Disconnect', cancel: 'Cancel',
    approveInBrowser: 'Approve in your browser', copyCode: 'Copy code', connected: 'Connected', tryAgain: 'Try again',
    permissions: 'Permissions requested', account: 'Connected account', revoke: 'Revoke access on GitHub',
    cliDetected: 'GitHub CLI detected', details: 'Details',
    errExpired: 'The code expired. Connect again.', errDenied: 'Access was denied on GitHub.',
    errNotConfigured: 'This build has no GitHub Client ID. Set LABEO_GITHUB_CLIENT_ID and rebuild.',
    errStorage: 'Secure storage isn’t available on this computer, so Labeo didn’t save the GitHub sign-in.',
    errNetwork: 'Labeo couldn’t reach GitHub. Check your connection and try again.', errUnknown: 'Connecting to GitHub didn’t finish. Try again.',
    avatarAlt: 'GitHub avatar',
  },
  settings: {
    autoRunReadOnly: 'Auto-run read-only commands',
    implementationAgent: 'Implementation agent',
    implementationAgentHint: 'New chats start with this agent. Labeo picks the model for each message automatically.',
    implementationAgentNone: 'No agent connected',
    usage: 'Usage', usageDesc: 'Your current usage and limits are shown on {agent}’s website.', viewUsage: 'View usage',
    usageOpenFailed: 'Couldn’t open the usage page in your browser.', viewUsageInOverview: 'View usage in Overview',
    autoRunReadOnlyHint: 'Reads and searches inside the project run without asking; anything that writes, deletes, installs, uses the network or leaves the project still asks.',
    connected: 'Connected', notConnected: 'Not connected', needsAttention: 'Needs attention', signInRow: 'Sign-in', methodCli: 'CLI login', methodApiKey: 'API key', methodSignInKey: 'API key from sign-in',
    roleRow: 'Role in Labeo chat', edit: 'Edit', moreActions: 'More actions for {agent}', changeApiKey: 'Change API key', credentialsFootnote: 'Labeo never sees your account credentials.',
    permissionsGroup: 'Permissions',
    title: 'Settings', agents: 'Agents', general: 'General', search: 'Search settings', status: 'Status', account: 'Account',
    setKey: 'Set key', changeKey: 'Change', keySet: 'A key is set.', keyUnset: 'No key set.', keyFromSignIn: 'Using the key from your sign-in.',
    keySaveFailed: 'Labeo couldn’t save the key in Windows Credential Manager. Try again.',
    checking: 'Checking…', ready: 'Ready, version {version}', readyShort: 'Ready · v{version}', notInstalled: 'Not installed', unsupported: 'Version {version} is too old. Labeo needs {range}.',
    probeFailed: 'Labeo couldn’t check this agent.', apiKey: 'API key', pasteKey: 'Paste key', keySaved: 'A key is saved.', removeKey: 'Remove key',
    useCliLogin: 'Use my CLI login', useApiKey: 'Use an API key', usingCliLogin: 'Using CLI login', usingApiKey: 'Using API key', cliLoginPending: 'Using the login your agent CLI already has. Labeo never sees your account credentials.',
    cliLoginCommand: 'Not signed in. Run {command} in your terminal to sign in, then check again.', signIn: 'Sign in with Cursor', signInShort: 'Sign in',
    signedInAs: 'Signed in as {account}', signedInAsPlan: 'Signed in as {account} · {plan}', signedIn: 'Signed in', notSignedIn: 'Not signed in.',
    openLogin: 'Open sign-in page', signOut: 'Sign out', finishInBrowser: 'Finish signing in in your browser.',
    cancelSignIn: 'Cancel sign-in', projects: 'Projects',
    themeDesc: 'Dark, light, or follow the system.', noMatch: 'No settings match.',
  },
  usageView: {
    title: 'Overview', rangeLabel: 'Range', range7d: '7d', range1m: '1m', range6m: '6m', range1y: '1y', rangeAll: 'All',
    agentLabel: 'Agent', allAgents: 'All',
    totalTokens: 'Total tokens', totalCost: 'Total cost', runs: 'Runs', avgRun: 'Avg / run',
    change: '{change} vs previous period', noPrevious: 'No previous data',
    tabsLabel: 'Usage tables', events: 'Events', byChat: 'By chat', chats: 'Chats', projects: 'Projects',
    agent: 'Agent', model: 'Model', date: 'Date', mode: 'Mode', tokens: 'Tokens', cost: 'Cost', chat: 'Chat', project: 'Project', lastUsed: 'Last used',
    modeAuto: 'Auto-edit', modeAsk: 'Ask', unknown: '—',
    search: 'Search by model or chat', noMatch: 'No events match.', noRange: 'No usage in this range.',
    pagination: 'Pages', prevPage: 'Previous page', nextPage: 'Next page', page: 'Page {n}',
    deletedChat: '{title} (deleted)', openChat: 'Open {title}', noProject: 'No project', sortBy: 'Sort by {column}',
    chart: 'Tokens per day', chartLabel: 'Tokens per day by agent',
    heatmap: 'Activity over the last 12 months', fewer: 'Fewer', more: 'More', mon: 'M', wed: 'W', fri: 'F',
    dayTip: '{date}: {tokens} tokens, {runs} runs', dayTipCost: '{date}: {tokens} tokens, {runs} runs, est. {cost}', dayTipNone: '{date}: no activity',
    mostActiveDay: 'Most active day', longestStreak: 'Longest streak', currentStreak: 'Current streak',
    days: '{n} days', dayOne: '1 day', none: 'None',
    empty: 'No usage yet. Token counts appear after an agent runs in Labeo.', note: 'Only usage through Labeo is counted.', chartEmpty: 'No usage in this range', noRuns: 'No runs yet',
    viewAgentUsage: 'View {agent} usage', loadFailed: 'Labeo couldn’t load usage.',
  },
  signIn: {
    idle: 'Not signed in.', 'waiting-for-browser': 'Finish signing in on the Cursor page.', verifying: 'Checking the key…', succeeded: 'Signed in.', failed: 'Sign-in didn’t finish.', expired: 'Your sign-in expired. Sign in again.',
  },
  // Inbox entries: task name plus a short, redacted line.
  notify: {
    untitled: 'Your chat', decisionTitle: '{task} needs you', command: 'Wants to run: {command}',
    tool: 'Wants to use {tool}.',
    question: 'Asks: {text}', recovery: 'Labeo closed during the run. Choose how to continue.',
    waitingTitle: '{task} is waiting for you', waitingBody: 'Asked: {text}', reminderTitle: '{task} still needs you',
    reminderBody: 'Answer within {seconds} s, or the agent stops and waits for you.', doneTitle: '{task} is ready to review', doneBody: 'Review the changes. Changes can be restored from each turn.',
    noChangesTitle: '{task} is done', noChangesBody: 'Finished with no file changes.', failedTitle: '{task} failed', recoveredTitle: '{task} was stopped',
    recoveredBody: 'Labeo closed during the run. Your work so far is saved.',
    trayOpen: 'Open Labeo Desk', trayQuit: 'Quit Labeo Desk', trayRunning: '{n} running', trayNeedYou: '{n} need you', trayIdle: 'Nothing running', overlay: '{n} chats need you',
  },
  inbox: { title: 'Inbox', empty: 'You’re all caught up.', markRead: 'Mark as read', markAllRead: 'Mark all as read', unread: 'Unread', loading: 'Loading…', unreadCount: '{n} unread' },
  approvals: {
    autoEdit: 'Auto-edit', ask: 'Ask before edits',
    defaultMode: 'Edit mode', defaultModeHint: 'Used by every new chat. Existing chats keep their mode.',
    reviewTitle: 'Review changes', undoAll: 'Undo all', undoAllConfirm: 'Restore every file this turn changed?', undo: 'Undo',
    undone: 'Restored {n} file(s).', undoFailed: 'Could not restore the files.', openDiff: 'Open diff for {file}', closeDiff: 'Close diff',
    created: 'new', deleted: 'deleted', lines: '+{add} −{del}',
  },
  labeo: {
    section: 'Labeo',
    newChat: 'New Labeo chat',
    title: 'Labeo',
    prompt: 'Tell Labeo what you need. It hands each request to the agent whose role fits, and reports back here.',
    placeholder: 'Ask Labeo…', replyPlaceholder: 'Type your reply…',
    emptyTitle: 'What should we work on?',
    emptySub: 'Labeo routes your request to Claude Code or Cursor based on their roles',
    mentionHint: 'Pick with @claude / @cursor',
    autoDesc: 'Picks the agent by role automatically',
    auto: 'Auto',
    you: 'You',
    handoff: 'Asked {agent}: {reason}',
    handoffNoReason: 'Asked {agent}',
    byMention: 'you mentioned it',
    byChip: 'you picked it',
    byChoice: 'you chose it',
    byOnly: 'the only agent available',
    byImplementation: 'Not sure who fits this one, so it went to {agent}, your Implementation agent.',
    reused: 'same chat as before',
    running: 'Working',
    waiting: 'Waiting for your reply',
    done: 'Done',
    failed: 'Failed',
    openChat: 'Open chat',
    asked: 'Asked {agent}',
    open: 'Open',
    fallbackNote: '{from} unavailable — used {to}',
    fallbackNotInstalled: 'not installed',
    fallbackNotReady: 'not ready (check Settings → Agents)',
    fallbackUsageLimit: 'usage limit reached', fallbackNotSignedIn: 'not signed in',
    failedOverUsageLimit: '{from} hit its usage limit, continued on {to}',
    failedOverNotSignedIn: '{from} is not signed in, continued on {to}',
    failedOverCrashed: '{from} stopped unexpectedly, continued on {to}',
    blockedUsageLimit: 'Usage limit reached', blockedNotSignedIn: 'Not signed in', openAgentSettings: 'Open Settings',
    chatDeleted: 'Chat deleted',
    routing: 'Choosing who should handle this…',
    choiceTitle: 'Who should handle this?',
    choiceReason: 'Not sure: {reason}',
    noticeBusy: '{agent} is still working on the previous request in its chat. Send again when it is done.',
    noticeNoAgent: 'No agent can run right now. Check Settings → Agents.',
    noticeFailed: 'Could not hand this off. Try again.',
    explainTitle: 'What changed',
    explainWhy: 'Why',
    explainSteps: 'Steps',
    explainWatch: 'Watch out',
    rolesTitle: 'Roles in the Labeo chat',
    rolesHint: "Describe each agent's job in your own words (any language). In the Labeo chat, Labeo reads these to decide who gets each request; when it is unsure, your Implementation agent takes it.",
    roleReset: 'Reset to default',
    roleSaved: 'Saved',
    roleMention: 'Mention: {m}',
    roleCustom: 'Your description',
    roleDefault: 'Default description',
    delete: 'Delete Labeo chat',
    sendError: 'Could not send. Try again.',
    childFailed: '{agent} could not finish this request.',
    retry: 'Retry',
  },
  agentRole: {
    explainPlan: 'Explain, plan, research, write, read files',
    writeCode: 'Write code, fix UI, run tests',
  },
  teammate: {
    new: 'New teammate',
    newIn: 'New teammate in {project}',
    newTitle: 'New teammate',
    editTitle: 'Edit teammate',
    name: 'Name',
    namePlaceholder: 'Frontend',
    role: 'Role',
    rolePlaceholder: 'Optional, e.g. Researches competitors, or Owns UI and styling',
    roleHint: 'What this teammate is responsible for. It goes into the agent\'s instructions for every message in this chat.',
    create: 'Create',
    save: 'Save',
    badName: 'Give the teammate a name.',
    nameTooLong: 'The name is too long (up to 60 characters).',
    badRole: 'The role is too long (up to 2,000 characters).',
    editRole: 'Edit role', addRole: 'Add role',
    deleteTitle: 'Delete {name}?',
    deleteBody: 'This removes the teammate and its chat history from Labeo. Files in your project are not affected.',
    running: 'Working',
    idle: 'Idle',
    label: 'Teammate',
    sameFile: '{other} edited {path} at the same time as this chat. Check the file before continuing so neither change is lost.',
    sameFileUnknown: 'Another chat edited {path} at the same time as this chat. Check the file before continuing so neither change is lost.',
  },
  ws: {
    sidebar: 'Chats', collapse: 'Hide sidebar', expand: 'Show sidebar', resize: 'Resize sidebar', search: 'Search chats', pickProject: 'Start a chat in', addProject: 'Add project…',
    newTaskHint: 'Ctrl+N. Shift-click: current project.', newChat: 'New chat', chatPrompt: 'What do you want to work on?', untitledChat: 'New chat',
    pinned: 'Pinned', active: 'Active', snoozed: 'Snoozed', settled: 'Settled', showMore: 'Show {n} more', showLess: 'Show less',
    noActive: 'Nothing active. Start a chat or wake one up below.', noMatch: 'No chats match.', working: 'Working', failed: 'Failed', review: 'Review',
    snooze: 'Snooze', snoozeHour: 'For 1 hour', snoozeTomorrow: 'Until tomorrow 9:00', snoozeMonday: 'Until Monday 9:00', unsnooze: 'Wake up now', snoozedUntil: 'Back {when}',
    settle: 'Settle', unsettle: 'Unsettle', rename: 'Rename', pin: 'Pin', unpin: 'Unpin', markUnread: 'Mark as unread', delete: 'Delete', deleteChat: 'Delete chat', deleteTitle: 'Delete this chat?',
    deleteConfirm: 'Delete', deleteBody: 'This removes the conversation from Labeo. Files in your project are not affected.', deleteKeep: 'Cancel', actions: 'Chat actions', more: 'More', needsYouIn: '{n} need you',
    homeTitle: 'Pick a chat, or start a new one.', homeBody: 'Agents edit your project folder. Changes can be restored from each turn.',
    composer: 'Message the agent', composerPlaceholder: 'Ask anything.', composerFollowUp: 'Ask a follow-up…', composerRunning: 'The agent is working. Stop it to change course.',
    composerDecision: 'Answer the decision above to continue.', composerFailed: 'Retry to run it again.',
    composerDraft: 'Send a message to start.', composerQueued: 'Waiting to start.', composerHint: 'Enter to send, Shift+Enter for a new line', model: 'Model', thinking: 'Thinking…', effort: 'Effort', agentModels: '{agent} models', defaultEffort: 'Default', noEffort: 'This model has no effort setting', effortUnavailable: 'Effort isn’t available for this model', autoModel: 'Auto', showMoreModels: 'Show more models', showFewerModels: 'Show fewer', otherAgentHint: 'New session with a handoff', modelLocked: 'You can change the model when the reply finishes', ranWith: 'Ran on {agent} · {model}', agentDefaultModel: '{agent} default',
    defaultModel: 'Default model', modeAsks: 'Asks before acting', modeFixed: 'Fixed permissions', modeNoCommands: 'No commands', options: 'Access and rules',
    you: 'You', changes: '{files} files, +{add} −{del}',
    appearance: 'Appearance', theme: 'Theme', themeDark: 'Dark', themeLight: 'Light', themeSystem: 'System',
    groupByProject: 'Group active chats by project', groupByProjectHint: 'One folder per project in the sidebar.',
    shortcuts: 'Keyboard', kNav: 'Move through chats', kOpen: 'Open the chat', kNew: 'New chat', kNewHere: 'New chat in this project', kComposer: 'Write to the agent',
    kNext: 'Next chat that needs you', kSearch: 'Search chats', kSidebar: 'Hide or show the sidebar', kHome: 'Home', kInbox: 'Inbox', kSettings: 'Settings', kEscape: 'Back to Home',
    nothingNeedsYou: 'Nothing needs you right now.', titleOptional: 'Title (optional)',
    closeFolderTitle: 'Close folder?',
    closeFolderBody: 'Agents are still running. Close anyway?',
    closeFolderConfirm: 'Close anyway',
    closeFolderKeep: 'Keep open',
    rowTitle: '{agent} · {title}',
  },
  attach: {
    button: 'Attach files', remove: 'Remove {name}', tooLarge: '{name} is larger than 20 MB.', unsupported: '{name} can’t be attached. Use an image or a text file.',
    tooMany: 'You can attach up to 10 files.', failed: 'Couldn’t attach {name}.', drop: 'Drop files to attach', preview: 'Image preview', open: 'Open {name}', list: 'Attachments',
    readingPdf: 'Reading PDF…', pdfFailed: 'Couldn’t read the text of this PDF. It will still be sent.',
  },
  browser: {
    toggle: 'Browser', panel: 'Browser', back: 'Back', forward: 'Forward', reload: 'Reload', external: 'Open in your browser',
    address: 'Search or enter address', resize: 'Resize browser', quoteEmpty: 'Couldn’t read the selected text',
    share: 'Share this page with the agent', unshare: 'Stop sharing this page', shareFirst: 'Click “Share this page with the agent” first',
    passwordBlocked: 'Nothing shared: a password field has focus', secure: 'Secure connection (https)', insecure: 'Not secure (http)',
    local: 'Local page on this computer (http)', insecureTyping: 'This page isn’t secure. Anything you type here can be read by others on the network. Don’t enter passwords or personal details.',
    typeAnyway: 'Type anyway', menu: 'Browser menu', clearData: 'Clear browsing data',
    clearDataDesc: 'Removes cookies, site storage and cache from the browser panel and signs you out of every site. Labeo never saves passwords.',
    cleared: 'Browsing data cleared', clearFailed: 'Couldn’t clear browsing data', privacy: 'Browser',
  },
};

/**
 * Other locales are overlays on English: a missing entry falls back to the English text, so a known key is never
 * rendered raw. Add an entry here for every new key that has a translation.
 */
type Overlay = { readonly [G in keyof Catalogue]?: { readonly [K in keyof Catalogue[G]]?: string } };
export const ja: Overlay = {
  nav: { overview: '概要' },
  teammate: {
    new: '新しいチームメイト',
    newIn: '{project} に新しいチームメイト',
    newTitle: '新しいチームメイト',
    editTitle: 'チームメイトを編集',
    name: '名前',
    namePlaceholder: 'フロントエンド',
    role: '役割',
    rolePlaceholder: '任意。例: 競合を調査する、UI とスタイルを担当',
    roleHint: 'このチームメイトの担当範囲。このチャットのすべてのメッセージでエージェントへの指示に入ります。',
    create: '作成',
    save: '保存',
    badName: '名前を入力してください。',
    nameTooLong: '名前が長すぎます（60 文字まで）。',
    badRole: '役割が長すぎます（2,000 文字まで）。',
    editRole: '役割を編集', addRole: '役割を追加',
    deleteTitle: '{name} を削除しますか？',
    deleteBody: 'チームメイトとチャット履歴を Labeo から削除します。プロジェクトのファイルは変わりません。',
    running: '作業中',
    idle: '待機中',
    label: 'チームメイト',
    sameFile: '{other} がこのチャットと同時に {path} を編集しました。どちらの変更も失われないよう、続ける前にファイルを確認してください。',
    sameFileUnknown: '別のチャットがこのチャットと同時に {path} を編集しました。どちらの変更も失われないよう、続ける前にファイルを確認してください。',
  },
  labeo: {
    newChat: '新しい Labeo チャット',
    prompt: 'やりたいことを書いてください。役割に合うエージェントに依頼し、結果をここで報告します。',
    placeholder: 'Labeo に依頼…', replyPlaceholder: '返事を入力…',
    emptyTitle: '何をしますか？',
    emptySub: '役割に合わせて Claude Code と Cursor に振り分けます',
    mentionHint: '@claude / @cursor で指定',
    autoDesc: '役割に合わせて自動で振り分け',
    auto: '自動',
    you: 'あなた',
    handoff: '{agent} に依頼: {reason}',
    handoffNoReason: '{agent} に依頼',
    byMention: '指名されたため',
    byChip: '選択されたため',
    byChoice: 'あなたが選んだため',
    byOnly: '使えるエージェントが1つのため',
    byImplementation: 'どちらが適任か判断できなかったため、実装エージェントの {agent} に依頼しました。',
    reused: '前回と同じチャット',
    running: '作業中',
    waiting: '返事待ち',
    done: '完了',
    failed: '失敗',
    openChat: 'チャットを開く',
    asked: '{agent} に依頼',
    open: '開く',
    fallbackNote: '{from} は使えません — {to} を使いました',
    fallbackNotInstalled: 'インストールされていません',
    fallbackNotReady: '準備ができていません（設定 → エージェント）',
    failedOverUsageLimit: '{from} が利用上限に達したため、{to} で続けました',
    failedOverNotSignedIn: '{from} にサインインしていないため、{to} で続けました',
    failedOverCrashed: '{from} が予期せず停止したため、{to} で続けました',
    chatDeleted: 'チャットは削除されました',
    routing: '担当を選んでいます…',
    choiceTitle: 'どちらに依頼しますか？',
    choiceReason: '判断できません: {reason}',
    noticeBusy: '{agent} はまだ前の依頼を処理中です。終わってからもう一度送ってください。',
    noticeNoAgent: '実行できるエージェントがありません。設定 → エージェントを確認してください。',
    noticeFailed: '依頼できませんでした。もう一度お試しください。',
    explainTitle: '変更内容',
    explainWhy: '理由',
    explainSteps: '手順',
    explainWatch: '注意点',
    rolesTitle: 'Labeo チャットでの役割',
    rolesHint: '各エージェントの担当を自由な言葉で書いてください。Labeo チャットはこれを読んで依頼先を決め、迷ったときは実装エージェントに依頼します。',
    roleReset: '既定に戻す',
    roleSaved: '保存しました',
    roleMention: '指名: {m}',
    roleCustom: 'あなたの説明',
    roleDefault: '既定の説明',
    delete: 'Labeo チャットを削除',
    sendError: '送信できませんでした。もう一度お試しください。',
    childFailed: '{agent} はこの依頼を完了できませんでした。',
    retry: '再試行',
  },
  usageView: {
    title: '概要', rangeLabel: '期間', range7d: '7日', range1m: '1か月', range6m: '6か月', range1y: '1年', rangeAll: 'すべて',
    agentLabel: 'エージェント', allAgents: 'すべて',
    totalTokens: '合計トークン', totalCost: '合計コスト', runs: '実行', avgRun: '平均 / 実行',
    change: '前の期間比 {change}', noPrevious: '前の期間のデータなし',
    tabsLabel: '使用量の表', events: 'イベント', byChat: 'チャット別', chats: 'チャット', projects: 'プロジェクト',
    agent: 'エージェント', model: 'モデル', date: '日時', mode: 'モード', tokens: 'トークン', cost: 'コスト', chat: 'チャット', project: 'プロジェクト', lastUsed: '最終使用',
    modeAuto: '自動編集', modeAsk: '確認', unknown: '—',
    search: 'モデルまたはチャットで検索', noMatch: '一致するイベントはありません。', noRange: 'この期間の使用量はありません。',
    pagination: 'ページ', prevPage: '前のページ', nextPage: '次のページ', page: '{n} ページ',
    deletedChat: '{title}（削除済み）', openChat: '{title} を開く', noProject: 'プロジェクトなし', sortBy: '{column}で並べ替え',
    chart: '1日あたりのトークン', chartLabel: 'エージェント別の1日あたりのトークン',
    heatmap: '過去12か月のアクティビティ', fewer: '少', more: '多', mon: '月', wed: '水', fri: '金',
    dayTip: '{date}: {tokens} トークン、{runs} 回', dayTipCost: '{date}: {tokens} トークン、{runs} 回、推定 {cost}', dayTipNone: '{date}: アクティビティなし',
    mostActiveDay: '最も使った日', longestStreak: '最長連続日数', currentStreak: '現在の連続日数',
    days: '{n} 日', dayOne: '1 日', none: 'なし',
    empty: 'まだ使用量はありません。Labeo でエージェントを実行するとトークン数が表示されます。', note: 'Labeo 経由の使用量のみを集計しています。', chartEmpty: 'この期間の使用量はありません', noRuns: 'まだ実行はありません',
    viewAgentUsage: '{agent} の使用量を見る', loadFailed: '使用量を読み込めませんでした。',
  },
  agentRole: {
    explainPlan: '説明・計画・調べもの・文章作成・ファイルを読む',
    writeCode: 'コードを書く・UIを直す・テストを回す',
  },
  ws: {
    composerPlaceholder: '何でも聞いてください。', composerFollowUp: '続けて質問…',
    model: 'モデル', effort: '推論の深さ', agentModels: '{agent} のモデル', defaultEffort: '既定', defaultModel: '既定のモデル',
    noEffort: 'このモデルには推論の深さの設定がありません', effortUnavailable: 'このモデルでは推論の深さを選べません', autoModel: '自動', showMoreModels: 'その他のモデルを表示', showFewerModels: '表示を減らす',
    otherAgentHint: '引き継いで新しいセッション', modelLocked: '返信が終わるとモデルを変更できます',
    ranWith: '{agent} · {model} で実行', agentDefaultModel: '{agent} の既定', thinking: '考え中…',
  },
  attach: {
    button: 'ファイルを添付', remove: '{name} を削除', tooLarge: '{name} は 20 MB を超えています。', unsupported: '{name} は添付できません。画像かテキストファイルを選んでください。',
    tooMany: '添付できるのは 10 ファイルまでです。', failed: '{name} を添付できませんでした。', drop: 'ドロップして添付', preview: '画像のプレビュー', open: '{name} を開く', list: '添付ファイル',
    readingPdf: 'PDF を読み込み中…', pdfFailed: 'この PDF のテキストを読み取れませんでした。送信はできます。',
  },
  approvals: {
    autoEdit: '自動で編集', ask: '編集前に確認',
    defaultMode: '編集モード', defaultModeHint: 'すべての新しいチャットで使われます。既存のチャットはそのままです。',
  },
};

export const catalogues: { readonly en: Catalogue; readonly ja: Overlay } = { en, ja };
export type Locale = keyof typeof catalogues;

type Leaves<T, P extends string = ''> = { [K in keyof T & string]: T[K] extends string ? `${P}${K}` : Leaves<T[K], `${P}${K}.`> }[keyof T & string];
export type CopyKey = Leaves<Catalogue>;

/** Looks up a key and fills `{name}` placeholders. Unknown locales fall back to English. */
export function t(key: CopyKey, params: Readonly<Record<string, string>> = {}, locale: string = 'en'): string {
  const cat = (catalogues as Record<string, Overlay>)[locale] ?? en;
  const [group, entry] = key.split('.') as [keyof Catalogue, string];
  const text = (cat[group] as Record<string, string> | undefined)?.[entry] ?? (en[group] as Record<string, string>)[entry] ?? key;
  return text.replace(/\{(\w+)\}/g, (_, p: string) => params[p] ?? `{${p}}`);
}
