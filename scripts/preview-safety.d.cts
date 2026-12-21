type Env = Record<string, string | undefined>;
export function isPreview(env?: Env): boolean;
export function approvedPreviewOrigin(value: string | undefined): string;
export function previewOrigin(env?: Env): string;
export function assertTestStripeKey(key: string | undefined): void;
export function checkPreview(env?: Env): string | undefined;
export function initializePreviewEnvironment(env?: Env): string | undefined;
export function assertE2ETarget(env?: Env): string;
