/** Non-secret GitHub results sent to the renderer. */
export interface GitHubRepo {
  readonly id: number;
  readonly name: string;
  readonly fullName: string;
  readonly owner: string;
  readonly private: boolean;
  readonly htmlUrl: string;
  readonly defaultBranch: string;
}

export interface GitHubPullRequest { readonly number: number; readonly title: string; readonly htmlUrl: string; readonly state: 'open' | 'closed' }

export interface GitHubIssue { readonly number: number; readonly title: string; readonly state: 'open' | 'closed'; readonly htmlUrl: string; readonly isPullRequest: boolean }
