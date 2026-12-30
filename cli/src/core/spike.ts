/**
 * Minimal ESM + CJS interop verification helper for `sema-core`.
 * Keeps all direct `sema-core` imports strictly inside `src/core/`.
 */

import { SemaCore, SemaSession } from 'sema-core';
import {
  MAIN_AGENT_ID,
  TOOL_NAME_PATCH_FILE,
  TOOL_NAME_RUN_SHELL,
  defaultCoreConfig,
  type PermissionLevel,
} from 'sema-core/types';
import type { SessionReadyData } from 'sema-core/event';

export interface CoreInteropCheckResult {
  readonly semaCoreExported: boolean;
  readonly semaSessionExported: boolean;
  readonly semaRootDir: string;
  readonly mainAgentId: string;
  readonly defaultPermissionLevel: PermissionLevel;
  readonly sampleTools: readonly [string, string];
  readonly defaultStream: boolean;
  readonly lifecycleDisposed: boolean;
}

/**
 * Verifies ESM named imports from `sema-core` (CJS) and exercises a full
 * `new SemaCore(...)` -> `getModelData()` -> `dispose()` lifecycle against
 * the supplied working directory.
 */
export async function verifyCoreInterop(
  workingDir: string,
): Promise<CoreInteropCheckResult> {
  const semaRootDir = SemaCore.getSemaRootDir();
  const core = new SemaCore({
    workingDir,
    logLevel: 'none',
    usageProduct: 'sema-code-cli',
    enableInputRetract: true,
    disableLLMLog: true,
    disableEventLog: true,
  });

  // Type-only assertion that `sema-core/event` types resolve cleanly in NodeNext ESM.
  const _eventTypeCheck: Pick<SessionReadyData, 'workingDir'> = { workingDir };
  void _eventTypeCheck;

  try {
    await core.getModelData();
  } finally {
    await core.dispose();
  }

  return {
    semaCoreExported: typeof SemaCore === 'function',
    semaSessionExported: typeof SemaSession === 'function',
    semaRootDir,
    mainAgentId: MAIN_AGENT_ID,
    defaultPermissionLevel: 'AutoEdit',
    sampleTools: [TOOL_NAME_PATCH_FILE, TOOL_NAME_RUN_SHELL],
    defaultStream: defaultCoreConfig.stream,
    lifecycleDisposed: true,
  };
}
