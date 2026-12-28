export interface CliCronTask {
  readonly id: string;
  readonly sessionId?: string;
  readonly schedule: string;
  readonly task: string;
  readonly title?: string;
  readonly repeat: boolean;
  readonly persist: boolean;
  readonly status: boolean;
  readonly filePath?: string;
  readonly createdAt: number;
  readonly describeCronExpression: string;
  readonly activatedAt: number;
  readonly lastFiredAt?: number;
  readonly nextFireAt: readonly number[];
}

export interface CronManagementService {
  getCronTasks(): Promise<readonly CliCronTask[]>;
  deleteCronTask(id: string): boolean;
  enableCronTask(id: string): boolean;
  disableCronTask(id: string): boolean;
  onCronUpdate(listener: () => void): () => void;
}
