import { fileURLToPath } from 'node:url';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import 'reflect-metadata';
import { install } from 'source-map-support';
import ILoggerModel from '../ILoggerModel.js';
import IConfiguration from '../IConfiguration.js';
import IAnnictApiModel from '../api/annict/IAnnictApiModel.js';
import IDBOperator from '../db/IDBOperator.js';
import container from '../ModelContainer.js';
import * as containerSetter from '../ModelContainerSetter.js';
import IEncodeFinishModel from './encode/IEncodeFinishModel.js';
import type IEncodeManageModel from './encode/IEncodeManageModel.js';
import type ISocketIOManageModel from './socketio/ISocketIOManageModel.js';
import IServiceServer from './IServiceServer.js';
import { isAddressInUseError, SERVICE_EXIT_CODE_ADDRESS_IN_USE, ServiceProcessMessage } from './ServiceProcess.js';
import ProcessShutdown from '../../util/ProcessShutdown.js';
install();

containerSetter.set(container);

const loggerModel = container.get<ILoggerModel>('ILoggerModel');
loggerModel.initialize(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'config', 'serviceLogConfig.yml'),
);

const log = loggerModel.getLogger();
let isFatalExitScheduled = false;
const scheduleFatalExit = (err: unknown): void => {
    if (isFatalExitScheduled) return;
    isFatalExitScheduled = true;
    const exitCode = isAddressInUseError(err) ? SERVICE_EXIT_CODE_ADDRESS_IN_USE : 1;
    setImmediate(() => process.exit(exitCode));
};
process.on('uncaughtException', err => {
    log.system.fatal(`uncaughtException: ${err}`);
    scheduleFatalExit(err);
});

process.on('unhandledRejection', err => {
    log.system.fatal(`unhandledRejection: ${err}`);
    scheduleFatalExit(err);
});

const shutdown = new ProcessShutdown(
    async reason => {
        log.system.info(`close service database connection: ${reason}`);
        await container.get<IDBOperator>('IDBOperator').closeConnection();
        if (reason === 'parent request' && process.connected && typeof process.send === 'function') {
            await new Promise<void>(resolve => {
                process.send?.({ type: 'update-shutdown-ready' } satisfies ServiceProcessMessage, () => resolve());
            });
        }
    },
    err => log.system.warn(`service database shutdown failed: ${err}`),
    5_000,
);

if (typeof process.send === 'function') {
    const heartbeat = setInterval(() => {
        if (shutdown.isStarted === false && process.connected) {
            process.send?.({ type: 'heartbeat' } satisfies ServiceProcessMessage);
        }
    }, 5_000);
    heartbeat.unref();
}

process.on('message', message => {
    if (
        typeof message !== 'object' ||
        message === null ||
        !('type' in message) ||
        message.type !== 'update-shutdown-request'
    ) {
        return;
    }
    shutdown.request('parent request');
});

const isProcessRunning = (pid: number): boolean => {
    try {
        process.kill(pid, 0);
        return true;
    } catch (err: any) {
        return err?.code !== 'ESRCH';
    }
};

const cleanupVodHlsTempDirs = (): void => {
    const tmpDir = container.get<IConfiguration>('IConfiguration').getConfig().temporaryDir ?? os.tmpdir();
    const webPlaybackPrefix = 'neoepgstation-web-playback-';
    const targetPrefixes = [
        'epgstation-vodhls-subtitles-',
        'epgstation-vodhls-',
        'epgstation-encoded-vodhls-',
        webPlaybackPrefix,
    ];
    let removedCount = 0;

    fs.mkdirSync(tmpDir, { recursive: true });
    for (const entry of fs.readdirSync(tmpDir, { withFileTypes: true })) {
        if (entry.isDirectory() === false || targetPrefixes.some(prefix => entry.name.startsWith(prefix)) === false) {
            continue;
        }
        const prefix = targetPrefixes.find(prefix => entry.name.startsWith(prefix))!;
        const ownerPid = Number(/^(\d+)(?:-|$)/.exec(entry.name.slice(prefix.length))?.[1]);
        // Directories without ownership information may belong to another instance.
        if (!Number.isSafeInteger(ownerPid) || ownerPid <= 0 || isProcessRunning(ownerPid)) continue;

        const targetPath = path.join(tmpDir, entry.name);
        try {
            fs.rmSync(targetPath, { force: true, recursive: true });
            removedCount++;
        } catch (err: any) {
            log.system.warn(`failed to remove playback temp dir: ${targetPath}`);
            log.system.warn(err);
        }
    }

    if (removedCount > 0) {
        log.system.info(`removed stale playback temp dirs: ${removedCount.toString(10)}`);
    }
};

cleanupVodHlsTempDirs();

const encodeFinishModel = container.get<IEncodeFinishModel>('IEncodeFinishModel');
encodeFinishModel.set();
container
    .get<ISocketIOManageModel>('ISocketIOManageModel')
    .setEncodeSource((id, key, since) =>
        container.get<IEncodeManageModel>('IEncodeManageModel').getProgressUpdate(id, key, since),
    );

const serviceServer = container.get<IServiceServer>('IServiceServer');
void serviceServer
    .start()
    .then(() => {
        if (shutdown.isStarted === false && process.connected) {
            process.send?.({ type: 'ready' } satisfies ServiceProcessMessage);
        }
    })
    .catch((err: any) => {
        log.system.fatal(err);
        console.error(err?.stack ?? err);
        scheduleFatalExit(err);
    });

const annictApiModel = container.get<IAnnictApiModel>('IAnnictApiModel');
let isAnnictRetryRunning = false;
const retryPendingAnnictWrites = async (): Promise<void> => {
    if (shutdown.isStarted || isAnnictRetryRunning) return;
    isAnnictRetryRunning = true;
    try {
        await annictApiModel.retryPendingEpisodeSyncs();
    } catch (err) {
        log.system.warn(`Annict pending write retry failed: ${err}`);
    } finally {
        isAnnictRetryRunning = false;
    }
};
const annictRetryStartupTimer = setTimeout(() => void retryPendingAnnictWrites(), 30_000);
annictRetryStartupTimer.unref();
const annictRetryTimer = setInterval(() => void retryPendingAnnictWrites(), 60_000);
annictRetryTimer.unref();
process.once('exit', () => {
    clearTimeout(annictRetryStartupTimer);
    clearInterval(annictRetryTimer);
});
