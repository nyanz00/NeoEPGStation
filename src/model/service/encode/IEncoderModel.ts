import type { EncodeInspection } from './EncodeInspection.js';
import * as apid from '../../../../api.js';

export interface AddEncodeOption extends apid.AddEncodeProgramOption {
    isSaveSameDirectory?: boolean;
    /** Internal automatic-encode release time. It is never accepted from the public API. */
    scheduledAt?: number;
}

export interface EncodeOption extends AddEncodeOption {
    runPreset?: apid.EncodeProfile;
    requestedStartAt?: number;
    encodeId: apid.EncodeId;
    /** Internal recovery metadata. It is never accepted from the public API. */
    resumeExistingAmatsukaze?: boolean;
    restartInterruptedAmatsukaze?: boolean;
    amatsukazeTaskId?: number;
    amatsukazeConsoleId?: number;
    recoveryStartedAt?: number;
    recoveryOutputFilePath?: string;
}

export interface EncodeProgressInfo {
    percent: number;
    log: string;
}

export type EncoderModelProvider = () => Promise<IEncoderModel>;

export interface IEncoderModel {
    setInspection(inspection: EncodeInspection): void;
    setOption(encodeOption: EncodeOption): void;
    setOnFinish(
        callback: (
            isError: boolean,
            outputFilePath: string | null,
            isCanceled: boolean,
            encoderMessage?: string,
            sourceStopped?: boolean,
        ) => void,
    ): void;
    setOnAmatsukazeTaskMatched(callback: (taskId: number) => void): void;
    start(): Promise<void>;
    cancel(): Promise<void>;
    getEncodeOption(): EncodeOption | null;
    getProgressInfo(): EncodeProgressInfo | null;
    getEncodeId(): apid.EncodeId | null;
    getOutputFilePath(): string | null;
    releaseOutputReservation(): void;
}
