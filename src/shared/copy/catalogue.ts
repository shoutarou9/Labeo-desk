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
  /** In-app terminal drawer. */
  readonly terminal: Entries<'title' | 'toggle' | 'close' | 'closeTab' | 'new' | 'resize' | 'home' | 'unavailable'>;
  /** In-app web preview pane. */
  readonly preview: Entries<'title' | 'toggle' | 'url' | 'reload' | 'desktop' | 'mobile' | 'openExternal' | 'close' | 'resize'>;
  /** Split Sessions: up to four chats in a row/column tree. */
  readonly split: Entries<'toggle' | 'close' | 'beside' | 'resize' | 'running' | 'waiting' | 'dropLeft' | 'dropRight' | 'dropTop' | 'dropBottom' | 'dropSwap' | 'dropOpen'>;
  readonly board: Entries<'title' | 'addProject' | 'projects' | 'openFolder'>;
  readonly project: Entries<'added' | 'notFound' | 'notARepo' | 'gitMissing' | 'alreadyAdded' | 'createGitFailed'>;
  readonly failure: Entries<Failure['kind']>;
  readonly signInFailure: Entries<SignInFailureReason>;
  readonly update: Entries<'aboutMenu' | 'aboutBody' | 'latest' | 'availableBody'
    | 'updateRestart' | 'later' | 'ok' | 'errorTitle' | 'errLaunch' | 'devBuild'
    | 'section' | 'version' | 'checkNow' | 'badgeTitle' | 'checking'
    | 'cardTitle' | 'cardBody' | 'cardAction' | 'cardDownloading' | 'cardDownloadingPct' | 'cardInstalling'>;
  readonly nav: Entries<'home' | 'tasks' | 'projects' | 'settings' | 'skip' | 'overview'>;
  readonly common: Entries<'loading' | 'error' | 'tryAgain' | 'cancel' | 'close' | 'back' | 'save' | 'remove' | 'readOnly' | 'readWrite' | 'minimize' | 'maximize' | 'restore'>;
  /** Folded fenced code blocks in Markdown replies. */
  readonly markdown: Entries<'fold' | 'showAll'>;
  readonly crash: Entries<'title' | 'reload' | 'copy' | 'copied' | 'copyFailed'>;
  readonly group: Entries<TaskGroup | 'all'>;
  readonly status: Entries<TaskStatus>;
  readonly tasks: Entries<'title' | 'new' | 'emptyBody' | 'noMatch' | 'filterState' | 'filterProject' | 'allProjects' | 'unread' | 'needsYou' | 'lastActivity'>;
  readonly newTask: Entries<'apiKeyNeeded' | 'cliLoginNotAllowed' | 'rules' | 'agentUnavailable' | 'needsKey' | 'emptyInstruction' | 'canRunCommands' | 'noCommands' | 'asksLive' | 'noLive'>;
  readonly detail: Entries<'notFound' | 'agent' | 'project' | 'runs' | 'run' | 'live' | 'liveEmpty' | 'liveLoading' | 'jumpToLatest' | 'decisions' | 'result' | 'noChanges' | 'files' | 'diffLoading' | 'diffEmpty' | 'pickFile' | 'agentClaim' | 'folders' | 'usage' | 'cost' | 'branch' | 'resumed' | 'filesChanged' | 'restoreTurn' | 'restoreConfirm' | 'restoreDone' | 'notCheckpointed' | 'showRuns' | 'hideRuns' | 'emptyReply'>;
  readonly controls: Entries<'start' | 'stop' | 'cancel' | 'retry' | 'followUp' | 'followUpHint' | 'send' | 'openFolder' | 'confirmCancel'>;
  readonly decision: Entries<'title' | 'permission' | 'allowOnce' | 'allowTask' | 'deny' | 'question' | 'answer' | 'send' | 'choice' | 'recovery' | 'resume' | 'restart' | 'cancelTask' | 'afterTurn' | 'agentAsks' | 'whyAgent' | 'gone' | 'expired' | 'askAgain' | 'sendFailed' | 'runCommand' | 'writeOutsideTitle' | 'allowAction' | 'showMore' | 'showLess'>;
  readonly keys: Entries<'enter' | 'esc'>;
  readonly devButtons: Entries<'title' | 'hint' | 'label' | 'disabled' | 'loading' | 'icon'>;
  readonly integrations: Entries<'title' | 'intro' | 'githubName' | 'githubDesc' | 'scopeRepo' | 'scopeReadUser' | 'connectedAs' | 'notConnected' | 'connect' | 'disconnect'
    | 'cancel' | 'approveInBrowser' | 'copyCode' | 'connected' | 'tryAgain' | 'permissions' | 'account' | 'revoke' | 'cliDetected' | 'details' | 'errExpired' | 'errDenied'
    | 'errNotConfigured' | 'errStorage' | 'errNetwork' | 'errUnknown' | 'avatarAlt'>;
  readonly settings: Entries<'connected' | 'notConnected' | 'needsAttention' | 'signInRow' | 'methodCli' | 'methodApiKey' | 'methodSignInKey' | 'edit' | 'moreActions' | 'changeApiKey' | 'credentialsFootnote' | 'title' | 'agents' | 'general' | 'search' | 'status' | 'account' | 'setKey' | 'changeKey' | 'keySet' | 'keyUnset' | 'keyFromSignIn' | 'keySaveFailed' |'checking' | 'ready' | 'readyShort' | 'notInstalled' | 'unsupported' | 'probeFailed' | 'apiKey' | 'pasteKey' | 'keySaved' | 'removeKey' | 'useCliLogin' | 'useApiKey' | 'usingCliLogin' | 'usingApiKey' | 'cliLoginPending' | 'cliLoginCommand' | 'cliLoginButton' | 'cliLoginButtonCodex' | 'cliLoginWaiting' | 'cliLoginFailed' | 'cliLoginFailedCodex' | 'signIn' | 'signInShort' | 'signedInAs' | 'signedInAsPlan' | 'signedIn' | 'notSignedIn' | 'openLogin' | 'signOut' | 'finishInBrowser' | 'cancelSignIn' | 'themeDesc' | 'noMatch' | 'usage' | 'usageDesc' | 'viewUsage' | 'usageOpenFailed' | 'viewUsageInOverview' | 'implementationAgent' | 'implementationAgentHint' | 'implementationAgentNone' | 'autoApprove' | 'autoApproveOn'>;
  readonly signIn: Entries<VendorSignInStatus>;
  readonly notify: Entries<'untitled' | 'decisionTitle' | 'command' | 'tool' | 'question' | 'recovery'
    | 'waitingTitle' | 'waitingBody' | 'reminderTitle' | 'reminderBody' | 'doneTitle' | 'doneBody' | 'noChangesTitle' | 'noChangesBody' | 'failedTitle' | 'recoveredTitle' | 'recoveredBody'
    | 'trayOpen' | 'trayQuit' | 'trayRunning' | 'trayNeedYou' | 'trayIdle' | 'overlay'>;
  /** File rows and the "Review changes" bar. */
  readonly approvals: Entries<'reviewTitle' | 'undoAll' | 'undoAllConfirm' | 'undo' | 'undone' | 'undoFailed' | 'openDiff' | 'closeDiff' | 'created' | 'deleted' | 'lines'>;
  /** First-run card above Settings. */
  readonly onboarding: Entries<'region' | 'prev' | 'next' | 'slide' | 'version' | 'agentsTitle' | 'agentsBody' | 'agentsAction' | 'integrationsTitle' | 'integrationsBody' | 'integrationsAction' | 'newsTitle' | 'newsBody' | 'newsAction'>;
  /** Rev 16: the workspace layout (sidebar, top bar, timeline, composer). */
  /** Chat attachments on the composer and in sent messages. */
  readonly attach: Entries<'button' | 'remove' | 'tooLarge' | 'unsupported' | 'tooMany' | 'failed' | 'drop' | 'preview' | 'open' | 'list' | 'readingPdf' | 'pdfFailed'>;
  /** Settings → Agents usage overview (Labeo-tracked runs only). */
  readonly usageView: Entries<'title' | 'subtitle' | 'rangeLabel' | 'range7d' | 'range1m' | 'range6m' | 'range1y' | 'rangeAll' | 'agentLabel' | 'allAgents' | 'totalTokens' | 'totalCost' | 'topModel' | 'topProject' | 'ofTokens' | 'modelDefault' | 'runs' | 'change' | 'tabsLabel' | 'events' | 'byChat' | 'chats' | 'projects' | 'agent' | 'model' | 'date' | 'mode' | 'tokens' | 'cost' | 'chat' | 'project' | 'lastUsed' | 'modeAuto' | 'modeAsk' | 'unknown' | 'search' | 'noMatch' | 'noRange' | 'pagination' | 'prevPage' | 'nextPage' | 'page' | 'deletedChat' | 'openChat' | 'noProject' | 'sortBy' | 'chart' | 'chartLabel' | 'activity' | 'heatmap' | 'fewer' | 'more' | 'mon' | 'wed' | 'fri' | 'dayTip' | 'dayTipCost' | 'dayTipNone' | 'mostActiveDay' | 'longestStreak' | 'currentStreak' | 'days' | 'dayOne' | 'none' | 'empty' | 'note' | 'chartEmpty' | 'noRuns' | 'viewAgentUsage' | 'loadFailed'>;
  /** The Labeo chat: one chat; each request goes to the agent picked in the composer. */
  readonly labeo: Entries<'section' | 'newChat' | 'title' | 'prompt' | 'placeholder' | 'replyPlaceholder' | 'auto' | 'you' | 'handoff' | 'handoffNoReason' | 'byMention' | 'byChip' | 'byChoice' | 'byOnly' | 'reused' | 'running' | 'waiting' | 'done' | 'failed' | 'openChat' | 'chatDeleted' | 'routing' | 'choiceTitle' | 'choiceReason' | 'noticeBusy' | 'noticeNoAgent' | 'noticeFailed' | 'explainTitle' | 'explainWhy' | 'explainSteps' | 'explainWatch' | 'delete' | 'sendError' | 'emptyTitle' | 'emptySub' | 'mentionHint' | 'autoDesc' | 'asked' | 'open' | 'childFailed' | 'retry' | 'fallbackNote' | 'handedFrom' | 'fallbackNotInstalled' | 'fallbackNotReady' | 'fallbackUsageLimit' | 'fallbackNotSignedIn' | 'failedOverUsageLimit' | 'failedOverNotSignedIn' | 'failedOverCrashed' | 'blockedUsageLimit' | 'blockedNotSignedIn' | 'openAgentSettings' | 'choices' | 'filesChanged' | 'statusWorking' | 'statusIdle' | 'statusWaiting' | 'timing' | 'sameFile' | 'sameFileUnknown' | 'emptyReply'>;
  readonly ws: Entries<'sidebar' | 'aiRail' | 'aiEmpty' | 'search' | 'noMatch' | 'addProject' | 'newChat' | 'chatPrompt' | 'untitledChat' | 'pinned' | 'active' | 'snoozed' | 'settled' | 'showMore' | 'showLess'
    | 'noActive' | 'working' | 'failed' | 'review' | 'snooze' | 'snoozeHour' | 'snoozeTomorrow' | 'snoozeMonday' | 'unsnooze' | 'snoozedUntil' | 'settle' | 'unsettle'
    | 'rename' | 'pin' | 'unpin' | 'deleteChat' | 'more' | 'chatActions' | 'needsYouIn'
    | 'homeTitle' | 'homeBody' | 'composer' | 'composerPlaceholder' | 'composerFollowUp' | 'composerRunning' | 'composerDecision' | 'composerFailed' | 'composerDraft' | 'composerQueued'
    | 'composerHint' | 'defaultModel' | 'model' | 'thinking' | 'effort' | 'noEffort' | 'effortUnavailable' | 'agentModels' | 'defaultEffort' | 'autoModel' | 'showMoreModels' | 'showFewerModels' | 'otherAgentHint' | 'modelLocked' | 'ranWith' | 'agentDefaultModel' | 'modeAsks' | 'modeFixed' | 'modeNoCommands' | 'you' | 'changes' | 'appearance' | 'theme' | 'themeDark' | 'themeLight'
    | 'themeSystem' | 'shortcuts' | 'kNew' | 'kNewHere' | 'kComposer' | 'kNext' | 'kSearch' | 'kSidebar' | 'kSplit' | 'kHome' | 'kInbox' | 'kSettings' | 'kEscape'
    | 'nothingNeedsYou' | 'rowTitle'
    | 'openFolder' | 'openFolderFailed' | 'folders' | 'folderName' | 'folderClose' | 'folderRemove' | 'folderRemoveHint' | 'folderHint' | 'noFolder'
    | 'gitPanel' | 'gitRefresh' | 'gitChanges' | 'gitGraph' | 'gitAhead' | 'gitBehind' | 'gitNoChanges' | 'gitNoCommits' | 'gitStaged'
    | 'gitFetch' | 'gitPull' | 'gitPush' | 'gitBranches' | 'gitSwitchBranch' | 'gitNewBranch' | 'gitNewBranchPlaceholder' | 'gitCreateBranch'
    | 'gitDismissError' | 'gitRemote' | 'gitCommit' | 'gitCommitPlaceholder'
    | 'gitPr' | 'gitPrNoGithub' | 'gitPrOnDefault' | 'gitPrTitle' | 'gitPrBody' | 'gitPrDraft' | 'gitCreatePr' | 'gitPrFailed' | 'gitPrCreated' | 'gitPrBase'
    | 'permAsk' | 'permAuto'>;
}

export const en: Catalogue = {
  app: { name: 'Labeo Desk', tagline: 'Hand work to AI. Keep it yours.' },
  terminal: {
    title: 'Terminal', toggle: 'Show or hide the terminal', close: 'Hide terminal',
    closeTab: 'Close terminal', new: 'New terminal',
    resize: 'Resize terminal', home: 'Home', unavailable: 'The terminal runs in the desktop app.',
  },
  preview: {
    title: 'Preview', toggle: 'Show or hide the preview', url: 'Address', reload: 'Reload',
    desktop: 'Desktop width', mobile: 'Mobile width', openExternal: 'Open in browser', close: 'Close preview', resize: 'Resize preview',
  },
  split: {
    toggle: 'Split chat', close: 'Close pane', beside: 'Open beside', resize: 'Resize panes',
    running: 'Running', waiting: 'Waiting for you',
    dropLeft: 'Split left', dropRight: 'Split right', dropTop: 'Split up', dropBottom: 'Split down', dropSwap: 'Swap', dropOpen: 'Open here',
  },
  board: {
    title: 'Board',
    addProject: 'Add project',
    projects: 'Projects',
    openFolder: 'Open folder',
  },
  project: {
    added: 'Added {name}.',
    notFound: 'That folder doesn’t exist.',
    notARepo: 'That folder can’t be used.',
    gitMissing: 'Git isn’t installed. Install Git for Windows, then try again.',
    alreadyAdded: 'This folder is already open in Labeo.',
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
    aboutMenu: 'About Labeo Desk', aboutBody: 'Labeo Desk v{version}',
    latest: 'You’re on the latest version (v{version}).', availableBody: 'Labeo Desk v{version} is available. Restart and update now?',
    updateRestart: 'Update and Restart', later: 'Later', ok: 'OK', errorTitle: 'Labeo Desk could not update.',
    errLaunch: 'The update could not be completed. Details are in the app log.',
    devBuild: 'This development build cannot update the installed app.',
    section: 'About & Updates', version: 'Version',
    checkNow: 'Check for Updates', badgeTitle: 'Labeo Desk v{version} is available', checking: 'Checking…',
    cardTitle: 'Labeo Desk v{available}',
    cardBody: 'New update ready to install.',
    cardAction: 'Update & Restart',
    cardDownloading: 'Downloading…',
    cardDownloadingPct: 'Downloading… {percent}%',
    cardInstalling: 'Installing update…',
  },
  onboarding: {
    region: 'What’s new', prev: 'Previous slide', next: 'Next slide', slide: '{title}. Slide {n} of {total}', version: 'v{version}',
    agentsTitle: 'Add your agents', agentsBody: 'Connect Claude Code, Cursor, Codex and Grok, then use them from any chat.', agentsAction: 'Set up agents',
    integrationsTitle: 'Integrations', integrationsBody: 'Connect GitHub and the other tools your agents work with.', integrationsAction: 'Open Integrations',
    newsTitle: 'What’s new', newsBody: 'Grok can now sign in as an agent, and a newer Labeo Desk can install from this sidebar.', newsAction: 'Get started',
  },
  nav: { home: 'Home', tasks: 'Chats', projects: 'Projects', settings: 'Settings', skip: 'Skip to content', overview: 'Overview' },
  common: { loading: 'Loading…', error: 'Something went wrong. Try again.', tryAgain: 'Try again', cancel: 'Cancel', close: 'Close', back: 'Back', save: 'Save', remove: 'Remove', readOnly: 'Read only', readWrite: 'Read and write', minimize: 'Minimize', maximize: 'Maximize', restore: 'Restore' },
  markdown: { fold: 'Collapse', showAll: 'Show all ({n} lines)' },
  crash: { title: 'Something went wrong.', reload: 'Reload', copy: 'Copy details', copied: 'Copied', copyFailed: 'Could not copy' },
  group: { all: 'All', draft: 'Draft', running: 'Running', 'needs-decision': 'Needs you', waiting: 'Waiting', done: 'Done', failed: 'Failed', cancelled: 'Cancelled' },
  status: {
    draft: 'Draft', proposed: 'Proposed', queued: 'Queued', running: 'Running', 'needs-decision': 'Needs your answer', review: 'Ready to review',
    interrupted: 'Interrupted', done: 'Done', failed: 'Failed', cancelled: 'Cancelled',
  },
  tasks: {
    title: 'Chats', new: 'New chat', emptyBody: 'Ask anything: research, writing, planning or code. Agents work in the project folder, and any file changes can be restored from each turn.',
    noMatch: 'No chats match these filters.', filterState: 'State', filterProject: 'Project', allProjects: 'All projects',
    unread: 'New activity', needsYou: 'Needs you', lastActivity: 'Last activity',
  },
  newTask: {
    rules: 'Rules and skills',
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
    emptyReply: 'No reply came back. Try again.',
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
    implementationAgent: 'Implementation agent',
    implementationAgentHint: 'New chats start with this agent. Labeo picks the model for each message automatically.',
    implementationAgentNone: 'No agent connected',
    usage: 'Usage', usageDesc: 'Your current usage and limits are shown on {agent}’s website.', viewUsage: 'View usage',
    usageOpenFailed: 'Couldn’t open the usage page in your browser.', viewUsageInOverview: 'View usage in Overview',
    connected: 'Connected', notConnected: 'Not connected', needsAttention: 'Needs attention', signInRow: 'Sign-in', methodCli: 'CLI login', methodApiKey: 'API key', methodSignInKey: 'API key from sign-in',
    edit: 'Edit', moreActions: 'More actions for {agent}', changeApiKey: 'Change API key', credentialsFootnote: 'Labeo never sees your account credentials.',
    title: 'Settings', agents: 'Agents', general: 'General', search: 'Search settings', status: 'Status', account: 'Account',
    setKey: 'Set key', changeKey: 'Change', keySet: 'A key is set.', keyUnset: 'No key set.', keyFromSignIn: 'Using the key from your sign-in.',
    keySaveFailed: 'Labeo couldn’t save the key in Windows Credential Manager. Try again.',
    checking: 'Checking…', ready: 'Ready, version {version}', readyShort: 'Ready · v{version}', notInstalled: 'Not installed', unsupported: 'Version {version} is too old. Labeo needs {range}.',
    probeFailed: 'Labeo couldn’t check this agent.', apiKey: 'API key', pasteKey: 'Paste key', keySaved: 'A key is saved.', removeKey: 'Remove key',
    useCliLogin: 'Use my CLI login', useApiKey: 'Use an API key', usingCliLogin: 'Using CLI login', usingApiKey: 'Using API key', cliLoginPending: 'Using the login your agent CLI already has. Labeo never sees your account credentials.',
    cliLoginCommand: 'Not signed in. Run {command} in your terminal to sign in, then check again.',
    cliLoginButton: 'Not signed in. Sign in opens Claude’s own login in a terminal window.',
    cliLoginButtonCodex: 'Not signed in. Sign in opens Codex’s own login in a terminal window.',
    cliLoginWaiting: 'Finish signing in in the terminal window.',
    cliLoginFailed: 'Couldn’t open Claude’s sign-in.',
    cliLoginFailedCodex: 'Couldn’t open Codex’s sign-in.',
    signIn: 'Sign in with Cursor', signInShort: 'Sign in',
    signedInAs: 'Signed in as {account}', signedInAsPlan: 'Signed in as {account} · {plan}', signedIn: 'Signed in', notSignedIn: 'Not signed in.',
    openLogin: 'Open sign-in page', signOut: 'Sign out', finishInBrowser: 'Finish signing in in your browser.',
    cancelSignIn: 'Cancel sign-in', 
    themeDesc: 'Dark, light, or follow the system.', noMatch: 'No settings match.',
    autoApprove: 'Auto-approve commands and file edits',
    autoApproveOn: 'Skips confirmation dialogs and runs commands and edits automatically.',
  },
  usageView: {
    title: 'Overview', subtitle: 'Your agent usage in Labeo', rangeLabel: 'Range', range7d: '7d', range1m: '1m', range6m: '6m', range1y: '1y', rangeAll: 'All',
    agentLabel: 'Agent', allAgents: 'All',
    totalTokens: 'Total tokens', totalCost: 'Total cost', topModel: 'Top model', topProject: 'Top project', ofTokens: 'of tokens', modelDefault: 'Default', runs: 'Runs',
    change: '{change} vs previous period',
    tabsLabel: 'Usage tables', events: 'Events', byChat: 'By chat', chats: 'Chats', projects: 'Projects',
    agent: 'Agent', model: 'Model', date: 'Date', mode: 'Mode', tokens: 'Tokens', cost: 'Cost', chat: 'Chat', project: 'Project', lastUsed: 'Last used',
    modeAuto: 'Auto-edit', modeAsk: 'Ask', unknown: '—',
    search: 'Search by model or chat', noMatch: 'No events match.', noRange: 'No usage in this range.',
    pagination: 'Pages', prevPage: 'Previous page', nextPage: 'Next page', page: 'Page {n}',
    deletedChat: '{title} (deleted)', openChat: 'Open {title}', noProject: 'No project', sortBy: 'Sort by {column}',
    chart: 'Tokens per day', chartLabel: 'Tokens per day by agent',
    activity: 'Activity', heatmap: 'Activity over the last 12 months', fewer: 'Fewer', more: 'More', mon: 'M', wed: 'W', fri: 'F',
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
  approvals: {
    reviewTitle: 'Review changes', undoAll: 'Undo all', undoAllConfirm: 'Restore every file this turn changed?', undo: 'Undo',
    undone: 'Restored {n} file(s).', undoFailed: 'Could not restore the files.', openDiff: 'Open diff for {file}', closeDiff: 'Close diff',
    created: 'new', deleted: 'deleted', lines: '+{add} −{del}',
  },
  labeo: {
    section: 'Labeo',
    newChat: 'New Labeo chat',
    title: 'Labeo',
    prompt: 'Tell Labeo what you need. The agent you picked works on it and reports back here.',
    placeholder: 'Ask Labeo…', replyPlaceholder: 'Type your reply…',
    emptyTitle: 'What should we work on?',
    emptySub: 'Pick Claude Code, Cursor, or Codex below, or leave it on Auto',
    mentionHint: 'Pick with @claude / @cursor / @codex',
    autoDesc: 'Picks a connected AI for each message',
    auto: 'Auto',
    you: 'You',
    handoff: 'Asked {agent}: {reason}',
    handoffNoReason: 'Asked {agent}',
    byMention: 'you mentioned it',
    byChip: 'you picked it',
    byChoice: 'you chose it',
    byOnly: 'the only agent available',
    reused: 'same chat as before',
    running: 'Working',
    waiting: 'Waiting for your reply',
    done: 'Done',
    failed: 'Failed',
    openChat: 'Open chat',
    asked: 'Asked {agent}',
    open: 'Open',
    fallbackNote: '{from} unavailable — used {to}',
    handedFrom: 'Handed off from {from}',
    fallbackNotInstalled: 'not installed',
    fallbackNotReady: 'not ready (check Settings → Agents)',
    fallbackUsageLimit: 'usage limit reached', fallbackNotSignedIn: 'not signed in',
    failedOverUsageLimit: '{from} hit its usage limit, continued on {to}',
    failedOverNotSignedIn: '{from} is not signed in, continued on {to}',
    failedOverCrashed: '{from} stopped unexpectedly, continued on {to}',
    blockedUsageLimit: 'Usage limit reached', blockedNotSignedIn: 'Not signed in', openAgentSettings: 'Open Settings', choices: 'Choices', filesChanged: 'Files changed',
    statusWorking: 'Working', statusIdle: 'Idle', statusWaiting: 'Waiting for you',
    timing: 'first token {first} · {total}',
    sameFile: '{other} edited {path} at the same time as this chat. Check the file before continuing so neither change is lost.',
    sameFileUnknown: 'Another chat edited {path} at the same time as this chat. Check the file before continuing so neither change is lost.',
    emptyReply: 'No reply came back. Try again.',
    chatDeleted: 'Chat deleted',
    routing: 'Sending…',
    choiceTitle: 'Who should handle this?',
    choiceReason: 'Not sure: {reason}',
    noticeBusy: '{agent} is still working on the previous request in its chat. Send again when it is done.',
    noticeNoAgent: 'No agent can run right now. Check Settings → Agents.',
    noticeFailed: 'Could not hand this off. Try again.',
    explainTitle: 'What changed',
    explainWhy: 'Why',
    explainSteps: 'Steps',
    explainWatch: 'Watch out',
    delete: 'Delete Labeo chat',
    sendError: 'Could not send. Try again.',
    childFailed: '{agent} could not finish this request.',
    retry: 'Retry',
  },
  ws: {
    sidebar: 'Chats', aiRail: 'AI chats', aiEmpty: 'No agents connected.', search: 'Search chats', noMatch: 'No chats match.', addProject: 'Add project…',
    newChat: 'New chat', chatPrompt: 'Hand over the work.', untitledChat: 'New chat',
    pinned: 'Pinned', active: 'Active', snoozed: 'Snoozed', settled: 'Settled', showMore: 'Show {n} more', showLess: 'Show less',
    noActive: 'Nothing active. Start a chat or wake one up below.', working: 'Working', failed: 'Failed', review: 'Review',
    snooze: 'Snooze', snoozeHour: 'For 1 hour', snoozeTomorrow: 'Until tomorrow 9:00', snoozeMonday: 'Until Monday 9:00', unsnooze: 'Wake up now', snoozedUntil: 'Back {when}',
    settle: 'Settle', unsettle: 'Unsettle', rename: 'Rename', pin: 'Pin', unpin: 'Unpin', deleteChat: 'Delete chat',
    more: 'More', chatActions: 'Chat actions: {title}', needsYouIn: '{n} need you',
    homeTitle: 'Pick a chat, or start a new one.', homeBody: 'Agents edit your project folder. Changes can be restored from each turn.',
    composer: 'Message the agent', composerPlaceholder: 'Ask anything.', composerFollowUp: 'Ask a follow-up…', composerRunning: 'The agent is working. Stop it to change course.',
    composerDecision: 'Answer the decision above to continue.', composerFailed: 'Retry to run it again.',
    composerDraft: 'Send a message to start.', composerQueued: 'Waiting to start.', composerHint: 'Enter to send, Shift+Enter for a new line', model: 'Model', thinking: 'Thinking…', effort: 'Effort', agentModels: '{agent} models', defaultEffort: 'Default', noEffort: 'This model has no effort setting', effortUnavailable: 'Effort isn’t available for this model', autoModel: 'Auto', showMoreModels: 'Show more models', showFewerModels: 'Show fewer', otherAgentHint: 'New session with a handoff', modelLocked: 'You can change the model when the reply finishes', ranWith: 'Ran on {agent} · {model}', agentDefaultModel: '{agent} default',
    defaultModel: 'Default model', modeAsks: 'Asks before acting', modeFixed: 'Fixed permissions', modeNoCommands: 'No commands',
    you: 'You', changes: '{files} files, +{add} −{del}',
    appearance: 'Appearance', theme: 'Theme', themeDark: 'Dark', themeLight: 'Light', themeSystem: 'System',
    permAsk: 'Ask', permAuto: 'Auto-run',
    shortcuts: 'Keyboard', kNew: 'New chat', kNewHere: 'New chat in this project', kComposer: 'Write to the agent',
    kNext: 'Next chat that needs you', kSearch: 'Search chats', kSidebar: 'Hide or show the chat', kSplit: 'Split chat', kHome: 'Home', kInbox: 'Waiting for you', kSettings: 'Settings', kEscape: 'Back from Settings',
    nothingNeedsYou: 'Nothing needs you right now.',
    rowTitle: '{agent} · {title}',
    openFolder: 'Open folder', openFolderFailed: 'Couldn’t open the folder picker.', folders: 'Folders', folderName: 'Folder', folderClose: 'Close folder',
    folderRemove: 'Remove folder', folderRemoveHint: 'The folder and its files stay on disk.',
    folderHint: 'The chat changes files inside these folders.',
    noFolder: 'No folder',
    gitPanel: 'Source control', gitRefresh: 'Refresh', gitChanges: 'Changes', gitGraph: 'Graph',
    gitAhead: '{n} ahead', gitBehind: '{n} behind', gitNoChanges: 'No changes', gitNoCommits: 'No commits yet',
    gitStaged: 'Staged',
    gitFetch: 'Fetch', gitPull: 'Pull', gitPush: 'Push', gitBranches: 'Branches', gitSwitchBranch: 'Switch branch ({branch})',
    gitNewBranch: 'New branch', gitNewBranchPlaceholder: 'Branch name', gitCreateBranch: 'Create',
    gitDismissError: 'Dismiss', gitRemote: 'Remote: {ref}',
    gitCommit: 'Commit (Ctrl+Enter)', gitCommitPlaceholder: 'Commit message',
    gitPr: 'Create pull request', gitPrNoGithub: 'No GitHub remote', gitPrOnDefault: 'Already on the default branch',
    gitPrTitle: 'Title', gitPrBody: 'Description', gitPrDraft: 'Draft', gitCreatePr: 'Create PR',
    gitPrFailed: 'Couldn’t create the pull request. Connect GitHub in Settings and try again.',
    gitPrCreated: 'PR #{n}', gitPrBase: 'Base branch',
  },
  attach: {
    button: 'Attach files', remove: 'Remove {name}', tooLarge: '{name} is larger than 20 MB.', unsupported: '{name} can’t be attached. Use an image or a text file.',
    tooMany: 'You can attach up to 10 files.', failed: 'Couldn’t attach {name}.', drop: 'Drop files to attach', preview: 'Image preview', open: 'Open {name}', list: 'Attachments',
    readingPdf: 'Reading PDF…', pdfFailed: 'Couldn’t read the text of this PDF. It will still be sent.',
  },
};

/**
 * Other locales are overlays on English: a missing entry falls back to the English text, so a known key is never
 * rendered raw. Add an entry here for every new key that has a translation.
 */
type Overlay = { readonly [G in keyof Catalogue]?: { readonly [K in keyof Catalogue[G]]?: string } };
export const ja: Overlay = {
  terminal: {
    title: 'ターミナル', toggle: 'ターミナルの表示/非表示', close: 'ターミナルを隠す',
    closeTab: 'このターミナルを閉じる', new: '新しいターミナル',
    resize: 'ターミナルのサイズ変更', home: 'ホーム', unavailable: 'ターミナルはデスクトップアプリで使えます。',
  },
  preview: {
    title: 'プレビュー', toggle: 'プレビューの表示/非表示', url: 'アドレス', reload: '再読み込み',
    desktop: 'デスクトップ幅', mobile: 'モバイル幅', openExternal: 'ブラウザで開く', close: 'プレビューを閉じる', resize: 'プレビューの幅を変える',
  },
  split: {
    toggle: 'チャットを分割', close: 'ペインを閉じる', beside: '横に開く', resize: 'ペインの幅を変える',
    running: '実行中', waiting: 'あなたの返事待ち',
    dropLeft: '左に分割', dropRight: '右に分割', dropTop: '上に分割', dropBottom: '下に分割', dropSwap: '入れ替え', dropOpen: 'ここで開く',
  },
  labeo: {
    newChat: '新しい Labeo チャット',
    prompt: 'やりたいことを書いてください。選んだエージェントが作業し、結果をここで報告します。',
    placeholder: 'Labeo に依頼…', replyPlaceholder: '返事を入力…',
    emptyTitle: '何をしますか？',
    emptySub: '下で Claude Code、Cursor、Codex を選ぶか、自動のままにしてください',
    mentionHint: '@claude / @cursor / @codex で指定',
    autoDesc: 'メッセージごとに接続中の AI を選びます',
    auto: '自動',
    you: 'あなた',
    handoff: '{agent} に依頼: {reason}',
    handoffNoReason: '{agent} に依頼',
    byMention: '指名されたため',
    byChip: '選択されたため',
    byChoice: 'あなたが選んだため',
    byOnly: '使えるエージェントが1つのため',
    reused: '前回と同じチャット',
    running: '作業中',
    waiting: '返事待ち',
    done: '完了',
    failed: '失敗',
    openChat: 'チャットを開く',
    asked: '{agent} に依頼',
    open: '開く',
    fallbackNote: '{from} は使えません — {to} を使いました',
    handedFrom: '{from}から引き継ぎ',
    fallbackNotInstalled: 'インストールされていません',
    fallbackNotReady: '準備ができていません（設定 → エージェント）',
    failedOverUsageLimit: '{from} が利用上限に達したため、{to} で続けました',
    failedOverNotSignedIn: '{from} にサインインしていないため、{to} で続けました',
    failedOverCrashed: '{from} が予期せず停止したため、{to} で続けました',
    chatDeleted: 'チャットは削除されました',
    routing: '送信しています…',
    choiceTitle: 'どちらに依頼しますか？',
    choiceReason: '判断できません: {reason}',
    noticeBusy: '{agent} はまだ前の依頼を処理中です。終わってからもう一度送ってください。',
    noticeNoAgent: '実行できるエージェントがありません。設定 → エージェントを確認してください。',
    noticeFailed: '依頼できませんでした。もう一度お試しください。',
    explainTitle: '変更内容',
    explainWhy: '理由',
    explainSteps: '手順',
    explainWatch: '注意点',
    delete: 'Labeo チャットを削除',
    sendError: '送信できませんでした。もう一度お試しください。',
    childFailed: '{agent} はこの依頼を完了できませんでした。',
    retry: '再試行',
    choices: '選択肢',
    filesChanged: '変更したファイル',
    statusWorking: '作業中', statusIdle: '待機中', statusWaiting: 'あなたの返事待ち',
    timing: '最初の応答 {first} · {total}',
    sameFile: '{other} がこのチャットと同時に {path} を編集しました。どちらの変更も失われないよう、続ける前にファイルを確認してください。',
    sameFileUnknown: '別のチャットがこのチャットと同時に {path} を編集しました。どちらの変更も失われないよう、続ける前にファイルを確認してください。',
    emptyReply: '応答がありませんでした。もう一度お試しください。',
  },
  usageView: {
    title: '概要', subtitle: 'Labeo でのエージェント使用量', rangeLabel: '期間', range7d: '7日', range1m: '1か月', range6m: '6か月', range1y: '1年', rangeAll: 'すべて',
    agentLabel: 'エージェント', allAgents: 'すべて',
    totalTokens: '合計トークン', totalCost: '合計コスト', topModel: 'よく使うモデル', topProject: 'よく使うプロジェクト', ofTokens: 'トークンの割合', modelDefault: '既定', runs: '実行',
    change: '前の期間比 {change}',
    tabsLabel: '使用量の表', events: 'イベント', byChat: 'チャット別', chats: 'チャット', projects: 'プロジェクト',
    agent: 'エージェント', model: 'モデル', date: '日時', mode: 'モード', tokens: 'トークン', cost: 'コスト', chat: 'チャット', project: 'プロジェクト', lastUsed: '最終使用',
    modeAuto: '自動編集', modeAsk: '確認', unknown: '—',
    search: 'モデルまたはチャットで検索', noMatch: '一致するイベントはありません。', noRange: 'この期間の使用量はありません。',
    pagination: 'ページ', prevPage: '前のページ', nextPage: '次のページ', page: '{n} ページ',
    deletedChat: '{title}（削除済み）', openChat: '{title} を開く', noProject: 'プロジェクトなし', sortBy: '{column}で並べ替え',
    chart: '1日あたりのトークン', chartLabel: 'エージェント別の1日あたりのトークン',
    activity: 'アクティビティ', heatmap: '過去12か月のアクティビティ', fewer: '少', more: '多', mon: '月', wed: '水', fri: '金',
    dayTip: '{date}: {tokens} トークン、{runs} 回', dayTipCost: '{date}: {tokens} トークン、{runs} 回、推定 {cost}', dayTipNone: '{date}: アクティビティなし',
    mostActiveDay: '最も使った日', longestStreak: '最長連続日数', currentStreak: '現在の連続日数',
    days: '{n} 日', dayOne: '1 日', none: 'なし',
    empty: 'まだ使用量はありません。Labeo でエージェントを実行するとトークン数が表示されます。', note: 'Labeo 経由の使用量のみを集計しています。', chartEmpty: 'この期間の使用量はありません', noRuns: 'まだ実行はありません',
    viewAgentUsage: '{agent} の使用量を見る', loadFailed: '使用量を読み込めませんでした。',
  },
  update: {
    cardDownloading: 'ダウンロードしています…',
    cardDownloadingPct: 'ダウンロードしています… {percent}%',
    cardInstalling: 'アップデートをインストールしています…',
  },
  detail: { emptyReply: '応答がありませんでした。もう一度お試しください。' },
  nav: { overview: '概要', home: 'ホーム', settings: '設定' },
  common: { back: '戻る' },
  markdown: { fold: '折りたたむ', showAll: 'すべて表示（全{n}行）' },

  ws: {
    kInbox: 'あなたの返事待ち', kHome: 'ホーム', kSidebar: 'チャットの表示/非表示', kSplit: 'チャットを分割', kSearch: 'チャットを検索', search: 'チャットを検索', noMatch: '一致するチャットはありません。', sidebar: 'チャット', aiRail: 'AIのチャット', aiEmpty: '接続されたエージェントはありません。',
    newChat: '新しいチャット', addProject: 'プロジェクトを追加…', showMore: 'さらに {n} 件', rename: '名前を変更',
    deleteChat: 'チャットを削除',
    more: 'その他', chatActions: 'チャットの操作: {title}',
    composerPlaceholder: '何でも聞いてください。', composerFollowUp: '続けて質問…',
    model: 'モデル', effort: '推論の深さ', agentModels: '{agent} のモデル', defaultEffort: '既定', defaultModel: '既定のモデル',
    noEffort: 'このモデルには推論の深さの設定がありません', effortUnavailable: 'このモデルでは推論の深さを選べません', autoModel: '自動', showMoreModels: 'その他のモデルを表示', showFewerModels: '表示を減らす',
    otherAgentHint: '引き継いで新しいセッション', modelLocked: '返信が終わるとモデルを変更できます',
    ranWith: '{agent} · {model} で実行', agentDefaultModel: '{agent} の既定', thinking: '考え中…',
    openFolder: 'フォルダーを開く', openFolderFailed: 'フォルダーを開く画面を表示できませんでした。', folders: 'フォルダー', folderName: 'フォルダー', folderClose: 'フォルダーを閉じる',
    folderRemove: 'フォルダーを外す', folderRemoveHint: 'フォルダーと中のファイルはそのまま残ります。',
    folderHint: 'チャットがこれらのフォルダーの中を変更します。',
    noFolder: 'フォルダなし',
    gitPanel: 'ソース管理', gitRefresh: '更新', gitChanges: '変更', gitGraph: 'グラフ',
    gitAhead: '{n} 先行', gitBehind: '{n} 遅れ', gitNoChanges: '変更なし', gitNoCommits: 'コミットはまだありません',
    gitStaged: 'ステージ済み',
    gitFetch: 'フェッチ', gitPull: 'プル', gitPush: 'プッシュ', gitBranches: 'ブランチ', gitSwitchBranch: 'ブランチを切り替え（{branch}）',
    gitNewBranch: '新しいブランチ', gitNewBranchPlaceholder: 'ブランチ名', gitCreateBranch: '作成',
    gitDismissError: '閉じる', gitRemote: 'リモート: {ref}',
    gitCommit: 'コミット (Ctrl+Enter)', gitCommitPlaceholder: 'コミットメッセージ',
    gitPr: 'プルリクエストを作成', gitPrNoGithub: 'GitHub リモートがありません', gitPrOnDefault: 'すでにデフォルトブランチです',
    gitPrTitle: 'タイトル', gitPrBody: '説明', gitPrDraft: '下書き', gitCreatePr: 'Create PR',
    gitPrFailed: 'プルリクエストを作成できませんでした。設定で GitHub を連携してから、もう一度試してください。',
    gitPrCreated: 'PR #{n}', gitPrBase: 'ベースブランチ',
    permAsk: '確認', permAuto: '自動実行',
  },
  attach: {
    button: 'ファイルを添付', remove: '{name} を削除', tooLarge: '{name} は 20 MB を超えています。', unsupported: '{name} は添付できません。画像かテキストファイルを選んでください。',
    tooMany: '添付できるのは 10 ファイルまでです。', failed: '{name} を添付できませんでした。', drop: 'ドロップして添付', preview: '画像のプレビュー', open: '{name} を開く', list: '添付ファイル',
    readingPdf: 'PDF を読み込み中…', pdfFailed: 'この PDF のテキストを読み取れませんでした。送信はできます。',
  },
  approvals: {
  },
  onboarding: {
    region: '最新情報', prev: '前のスライド', next: '次のスライド', slide: '{title}。{total} 枚中 {n} 枚目', version: 'v{version}',
    agentsTitle: 'エージェントを追加', agentsBody: 'Claude Code、Cursor、Codex、Grok を接続して、どのチャットからでも使えます。', agentsAction: 'エージェントを設定',
    integrationsTitle: 'Integrations', integrationsBody: 'GitHub など、エージェントが使うサービスを接続できます。', integrationsAction: 'Integrations を開く',
    newsTitle: '最新情報', newsBody: 'Grok にもサインインでき、新しい Labeo Desk はこのサイドバーからインストールできます。', newsAction: 'はじめる',
  },
  settings: {
    cliLoginButton: '未サインインです。サインインすると、Claude 自身のログインがターミナルで開きます。',
    cliLoginButtonCodex: '未サインインです。サインインすると、Codex 自身のログインがターミナルで開きます。',
    cliLoginWaiting: '開いたターミナルでサインインを完了してください。',
    cliLoginFailed: 'Claude のサインインを開けませんでした。',
    cliLoginFailedCodex: 'Codex のサインインを開けませんでした。',
    signInShort: 'サインイン',
    autoApprove: 'コマンド・ファイル編集を自動許可する',
    autoApproveOn: '確認ダイアログをスキップしてコマンド実行や編集を自動で進めます',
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
