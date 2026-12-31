import React from 'react';
import { Command } from 'commander';
import { render } from 'ink';
import { createRequire } from 'node:module';
import { startCliApp } from './app/bootstrap.js';
import { formatDoctorReport, runDoctor } from './cli/doctor.js';
import {
  emitSubcommandResult,
  EXIT_ERROR,
  EXIT_OK,
  runBrowserSubcommand,
  runConfigSubcommand,
  runHistorySubcommand,
  runMcpSubcommand,
  runModelSubcommand,
  runSkillSubcommand,
  runUsageSubcommand,
} from './cli/subcommands.js';
import { verifyCoreInterop } from './core/spike.js';
import { SpikeApp } from './tui/SpikeApp.js';

const require = createRequire(import.meta.url);
const pkg = require('../package.json') as { name: string; version: string };

async function runSpike(cwd: string): Promise<void> {
  const result = await verifyCoreInterop(cwd);
  const instance = render(
    React.createElement(SpikeApp, {
      summary: {
        pkgName: pkg.name,
        pkgVersion: pkg.version,
        semaCoreExported: result.semaCoreExported,
        semaSessionExported: result.semaSessionExported,
        defaultPermissionLevel: result.defaultPermissionLevel,
        sampleTools: result.sampleTools,
      },
    }),
  );
  instance.unmount();
}

const program = new Command();

program
  .name(pkg.name)
  .description('Interactive terminal coding agent powered by sema-core')
  .version(pkg.version)
  .option('--cwd <dir>', 'Working directory', process.cwd())
  .option('--model <name>', 'Model name for this session')
  .option('--mode <mode>', 'Agent mode: Agent | Plan | Design')
  .option(
    '--permission <level>',
    'Permission level: Ask | AutoEdit | AutoRun | Bypass',
  )
  .option(
    '--resume [sessionId]',
    'Resume a previous session by ID, or open the interactive session picker',
  )
  .option(
    '-c, --continue',
    'Continue the most recent session in the current working directory',
  )
  .option('--replay <file>', 'Replay a JSONL session event fixture offline')
  .option(
    '--delay',
    'Simulate step delayMs during --replay (skipped by default)',
  )
  .option('--spike', 'Run ESM + Ink 5 + sema-core interop verification spike')
  .action(
    async (opts: {
      cwd: string;
      model?: string;
      mode?: string;
      permission?: string;
      resume?: string | boolean;
      continue?: boolean;
      replay?: string;
      delay?: boolean;
      spike?: boolean;
    }) => {
      if (opts.spike) {
        await runSpike(opts.cwd);
        return;
      }

      await startCliApp({
        pkgName: pkg.name,
        pkgVersion: pkg.version,
        cwd: opts.cwd,
        model: opts.model,
        mode: opts.mode,
        permission: opts.permission,
        resume: opts.resume,
        continue: opts.continue,
        replay: opts.replay,
        replayDelay: Boolean(opts.delay),
      });
    },
  );

function resolveCwd(localCwd?: string): string {
  const globalOpts = program.opts<{ cwd?: string }>();
  return localCwd || globalOpts.cwd || process.cwd();
}

program
  .command('doctor')
  .description('Diagnose Node.js, SEMA_ROOT, config, models, git/rg, and extensions')
  .option('--cwd <dir>', 'Working directory')
  .option('--check-api', 'Test API connectivity for the active main model')
  .option('--model <name>', 'Specific model name to test with --check-api')
  .option('--json', 'Output structured JSON report')
  .action(
    async (opts: {
      cwd?: string;
      checkApi?: boolean;
      model?: string;
      json?: boolean;
    }) => {
      const report = await runDoctor({
        cwd: resolveCwd(opts.cwd),
        pkgName: pkg.name,
        pkgVersion: pkg.version,
        checkApi: Boolean(opts.checkApi),
        model: opts.model,
      });
      const output = opts.json
        ? JSON.stringify(report, null, 2)
        : formatDoctorReport(report);
      await emitSubcommandResult({
        exitCode: report.ok ? EXIT_OK : EXIT_ERROR,
        stdout: output,
        stderr: '',
      });
    },
  );

program
  .command('config [action] [key] [value]')
  .description('Manage CLI configuration (list | get <key> | set <key> <val> | path)')
  .option('--cwd <dir>', 'Working directory')
  .option('--json', 'Output structured JSON')
  .action(
    async (
      action: string | undefined,
      key: string | undefined,
      value: string | undefined,
      opts: { cwd?: string; json?: boolean },
    ) => {
      const args: string[] = [];
      if (action !== undefined) args.push(action);
      if (key !== undefined) args.push(key);
      if (value !== undefined) args.push(value);
      const res = runConfigSubcommand(args, {
        cwd: resolveCwd(opts.cwd),
        json: Boolean(opts.json),
      });
      await emitSubcommandResult(res);
    },
  );

program
  .command('model [action] [name]')
  .description('Manage models (list | use <name>)')
  .option('--cwd <dir>', 'Working directory')
  .option('--json', 'Output structured JSON')
  .action(
    async (
      action: string | undefined,
      name: string | undefined,
      opts: { cwd?: string; json?: boolean },
    ) => {
      const args: string[] = [];
      if (action !== undefined) args.push(action);
      if (name !== undefined) args.push(name);
      const res = await runModelSubcommand(args, {
        cwd: resolveCwd(opts.cwd),
        json: Boolean(opts.json),
      });
      await emitSubcommandResult(res);
    },
  );

program
  .command('mcp [action] [name]')
  .description('Manage MCP servers (list | enable <name> | disable <name> | remove <name>)')
  .option('--cwd <dir>', 'Working directory')
  .option('--json', 'Output structured JSON')
  .action(
    async (
      action: string | undefined,
      name: string | undefined,
      opts: { cwd?: string; json?: boolean },
    ) => {
      const args: string[] = [];
      if (action !== undefined) args.push(action);
      if (name !== undefined) args.push(name);
      const res = await runMcpSubcommand(args, {
        cwd: resolveCwd(opts.cwd),
        json: Boolean(opts.json),
      });
      await emitSubcommandResult(res);
    },
  );

program
  .command('skill [action] [name]')
  .description('Manage skills (list | enable <name> | disable <name> | remove <name>)')
  .option('--cwd <dir>', 'Working directory')
  .option('--json', 'Output structured JSON')
  .action(
    async (
      action: string | undefined,
      name: string | undefined,
      opts: { cwd?: string; json?: boolean },
    ) => {
      const args: string[] = [];
      if (action !== undefined) args.push(action);
      if (name !== undefined) args.push(name);
      const res = await runSkillSubcommand(args, {
        cwd: resolveCwd(opts.cwd),
        json: Boolean(opts.json),
      });
      await emitSubcommandResult(res);
    },
  );

program
  .command('history [action] [sessionId]')
  .description('Manage local session history (list | delete <sessionId>)')
  .option('--cwd <dir>', 'Filter history list by working directory')
  .option('--limit <n>', 'Maximum number of entries to list')
  .option('--json', 'Output structured JSON')
  .action(
    async (
      action: string | undefined,
      sessionId: string | undefined,
      opts: { cwd?: string; limit?: string; json?: boolean },
    ) => {
      const args: string[] = [];
      if (action !== undefined) args.push(action);
      if (sessionId !== undefined) args.push(sessionId);
      const parsedLimit =
        opts.limit !== undefined ? Number.parseInt(opts.limit, 10) : undefined;
      const res = await runHistorySubcommand(
        args,
        {
          cwd: resolveCwd(opts.cwd),
          json: Boolean(opts.json),
        },
        {
          filterCwd: opts.cwd,
          limit:
            parsedLimit !== undefined && Number.isFinite(parsedLimit)
              ? parsedLimit
              : undefined,
        },
      );
      await emitSubcommandResult(res);
    },
  );

program
  .command('usage')
  .description('Show CLI token and tool usage statistics')
  .option('--days <range>', 'Time range: 7 | 30 | all', '7')
  .option('--cwd <dir>', 'Working directory')
  .option('--json', 'Output structured JSON')
  .action(
    async (opts: { days?: string; cwd?: string; json?: boolean }) => {
      const res = await runUsageSubcommand(opts.days, {
        cwd: resolveCwd(opts.cwd),
        json: Boolean(opts.json),
      });
      await emitSubcommandResult(res);
    },
  );

program
  .command('browser [action]')
  .description('Manage Chrome browser control (status | on | off)')
  .option('--cwd <dir>', 'Working directory')
  .option('--json', 'Output structured JSON')
  .action(
    async (
      action: string | undefined,
      opts: { cwd?: string; json?: boolean },
    ) => {
      const args: string[] = [];
      if (action !== undefined) args.push(action);
      const res = await runBrowserSubcommand(args, {
        cwd: resolveCwd(opts.cwd),
        json: Boolean(opts.json),
      });
      await emitSubcommandResult(res);
    },
  );

await program.parseAsync(process.argv);
