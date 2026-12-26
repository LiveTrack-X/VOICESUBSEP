export type UpdateStatus = {
  state: 'unconfigured' | 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'installing' | 'error';
  configured: boolean;
  revision?: number;
  autoCheck?: boolean;
  preferenceError?: boolean;
  checkedAt?: number;
  retry?: 'check' | 'download' | 'install';
  downloadBytes?: number;
  transferred?: number;
  phase?: 'download' | 'assemble';
  releasePage?: string;
  currentVersion: string;
  availableVersion?: string;
  progress?: number;
  message?: string;
  error?: string;
};
export type RestoreProgress = { operationId: string; stage: 'verify' | 'prepare' | 'cache' | 'transfer'; bytes: number; total: number };
export interface DesktopBridge {
  listFonts?(): Promise<{ available: boolean; fonts: string[]; issue?: string }>;
  importMedia?(file: File): Promise<{ status: 'ready'; media: import('./api').MediaInfo; timings?: {copyMs:number;probeMs:number;commitMs:number} } | { status: 'error'; httpStatus: number; message: string } | null>;
  rememberMedia?(file: File, request: { projectId: string; identity: import('./mediaIdentity').MediaIdentity; mediaId: string }): Promise<{ remembered: boolean }>;
  restoreMedia?(request: { projectId: string; identity: import('./mediaIdentity').MediaIdentity; operationId: string }): Promise<{ status: 'ready'; media: import('./api').MediaInfo } | { status: 'unremembered' | 'missing' | 'changed' | 'unavailable' | 'cancelled' }>;
  onMediaRestoreProgress?(callback: (progress: RestoreProgress) => void): () => void;
  cancelMediaRestore?(operationId: string): Promise<{ cancelled: boolean }>;
  saveDocumentPdf?(request: { html: string; suggestedName: string }): Promise<{ status: "saved" | "cancelled"; filePath?: string }>;
  appVersion(): Promise<string>;
  updateStatus(): Promise<UpdateStatus>;
  setAutoUpdateCheck?(enabled: boolean): Promise<UpdateStatus>;
  onUpdateStatus(callback: (status: UpdateStatus) => void): () => void;
  checkUpdate(): Promise<UpdateStatus>;
  downloadUpdate(): Promise<UpdateStatus>;
  installUpdate(): Promise<UpdateStatus>;
}
declare global { interface Window { voicesubsepDesktop?: DesktopBridge } }
