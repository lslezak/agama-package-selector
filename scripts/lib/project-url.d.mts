export function webUrl(remote: string): string | undefined;
export function projectUrl(env?: Record<string, string | undefined>, origin?: () => string): string;
export function pagesUrl(repoUrl: string): string | undefined;
