import {
    EncodedAudioPacketSource,
    EncodedPacketSink,
    EncodedVideoPacketSource,
    Input,
    MATROSKA,
    MP4,
    Mp4OutputFormat,
    NullTarget,
    Output,
    UrlSource,
    type InputAudioTrack,
    type EncodedPacket,
    type InputVideoTrack,
} from 'mediabunny';

function update(buffer: SourceBuffer, signal: AbortSignal, operation: () => void): Promise<void> {
    signal.throwIfAborted();
    return new Promise(resolve => {
        const finish = (): void => {
            signal.removeEventListener('abort', finish);
            buffer.removeEventListener('updateend', finish);
            resolve();
        };
        operation();
        signal.addEventListener('abort', finish);
        buffer.addEventListener('updateend', finish);
    });
}

async function prepare(track: InputVideoTrack | InputAudioTrack) {
    const config = await track.getDecoderConfig();
    if (!config) throw new Error('Unsupported recording codec');
    const mime = (track.isVideoTrack() ? 'video' : 'audio') + '/mp4; codecs="' + config.codec + '"';
    if (!MediaSource.isTypeSupported(mime)) throw new Error('Unsupported MSE format: ' + mime);
    const sink = new EncodedPacketSink(track);
    if (track.isVideoTrack()) {
        const codec = await track.getCodec();
        if (!codec) throw new Error('Missing video codec');
        return {
            mime,
            sink,
            create: (output: Output) => {
                const source = new EncodedVideoPacketSource(codec);
                output.addVideoTrack(source);
                return (packet: EncodedPacket, first: boolean) => source.add(packet, first ? { decoderConfig: config as VideoDecoderConfig } : undefined);
            },
            kind: 'video' as const,
        };
    }
    const codec = await track.getCodec();
    if (!codec) throw new Error('Missing audio codec');
    return {
        mime,
        sink,
        create: (output: Output) => {
            const source = new EncodedAudioPacketSource(codec);
            output.addAudioTrack(source);
            return (packet: EncodedPacket, first: boolean) => source.add(packet, first ? { decoderConfig: config as AudioDecoderConfig } : undefined);
        },
        kind: 'audio' as const,
    };
}

type Track = Awaited<ReturnType<typeof prepare>>;

export async function streamRecording(
    media: MediaSource,
    element: HTMLVideoElement,
    url: string,
    index: number,
    position: number,
    signal: AbortSignal,
    fail: (error: unknown) => void,
    rejected: (previous: number) => void,
    applied: (index: number) => void,
): Promise<(index: number) => void> {
    signal.throwIfAborted();
    const input = new Input({
        formats: [MP4, MATROSKA],
        source: new UrlSource(url, { maxCacheSize: 32 * 1024 * 1024, getRetryDelay: n => (n < 2 ? 0.5 : null), handleUnhandledError: fail }),
    });
    signal.addEventListener('abort', () => input.dispose(), { once: true });
    const video = await input.getPrimaryVideoTrack();
    const tracks = await input.getAudioTracks();
    if (!video || !tracks[index]) throw new Error('Recording track unavailable');
    const [picture, initial, duration] = await Promise.all([prepare(video), prepare(tracks[index]), video.getDurationFromMetadata()]);
    if (duration === null || !Number.isFinite(duration) || duration <= 0) throw new Error('Recording duration unavailable');
    signal.throwIfAborted();
    media.duration = duration;
    let current = initial;
    let currentIndex = index;
    let request = 0;
    let awaitingAudio = false;

    // Each buffer owns its reader and write queue. Replacing audio never cancels the video reader.
    function createReader(firstTrack: Track) {
        let mime = firstTrack.mime;
        const buffer = media.addSourceBuffer(mime);
        buffer.addEventListener('error', () => fail(new Error('Recording fragment rejected')), { signal });
        let generation = 0;
        let bufferedGeneration = 0;
        let validFrom = 0;
        let pending = Promise.resolve();
        let finished = false;

        async function pump(track: Track, target: number, switching: boolean, id: number): Promise<void> {
            const stale = () => signal.aborted || generation !== id;
            if (stale()) return;
            // Leave a short audio lead for the decoder while the new packets are being fetched.
            let time = target;
            if (switching && element.readyState >= HTMLMediaElement.HAVE_METADATA) {
                time = element.currentTime;
                if (!element.paused && element.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) time += 0.3;
            }
            const packet = (track.kind === 'video' ? await track.sink.getKeyPacket(time) : await track.sink.getPacket(time)) ?? (await track.sink.getFirstPacket());
            if (!packet) throw new Error('Missing recording packet');
            if (stale()) return;
            if (buffer.buffered.length) {
                await update(buffer, signal, () => buffer.remove(switching ? Math.max(0, packet.timestamp) : 0, Infinity));
                if (stale()) return;
            }
            if (media.readyState === 'open') buffer.abort();
            if (mime !== track.mime) {
                buffer.changeType(track.mime);
                mime = track.mime;
            }
            bufferedGeneration = id;
            validFrom = switching ? packet.timestamp : 0;
            const boxes: Uint8Array[] = [];
            let hasMedia = false;
            const collect = (box: Uint8Array) => boxes.push(box);
            const output = new Output({
                target: new NullTarget(),
                format: new Mp4OutputFormat({
                    fastStart: 'fragmented',
                    minimumFragmentDuration: track.kind === 'video' ? 1 : 0.25,
                    onFtyp: collect,
                    onMoov: collect,
                    onMoof: collect,
                    onMdat: box => {
                        hasMedia = true;
                        collect(box);
                    },
                }),
            });
            const add = track.create(output);
            const flush = async (): Promise<void> => {
                for (const box of boxes) {
                    if (stale()) return;
                    await update(buffer, signal, () => buffer.appendBuffer(box as Uint8Array<ArrayBuffer>));
                }
                boxes.length = 0;
                if (!stale() && hasMedia && track === current && awaitingAudio && buffer.buffered.length > 0) {
                    awaitingAudio = false;
                    applied(currentIndex);
                }
            };
            try {
                await output.start();
                let first = true;
                for await (const chunk of track.sink.packets(packet)) {
                    if (stale()) return;
                    await add(chunk, first);
                    first = false;
                    if (!boxes.length) continue;
                    await flush();
                    if (stale()) return;
                    const ranges = buffer.buffered;
                    if (!ranges.length) continue;
                    if (ranges.start(0) < element.currentTime - 30) {
                        await update(buffer, signal, () => buffer.remove(0, element.currentTime - 15));
                    }
                    while (!stale() && ranges.end(ranges.length - 1) > element.currentTime + 20) {
                        await new Promise(resolve => setTimeout(resolve, 100));
                    }
                }
                if (stale()) return;
                await output.finalize();
                await flush();
                if (stale()) return;
                finished = true;
                if (images.done() && sound.done() && media.readyState === 'open') media.endOfStream();
            } finally {
                if (output.state === 'started') await output.cancel();
            }
        }

        return {
            done: () => finished,
            contains(time: number) {
                if (bufferedGeneration !== generation || time < validFrom) return false;
                const ranges = buffer.buffered;
                for (let i = 0; i < ranges.length; i++) {
                    if (ranges.start(i) <= time && time < ranges.end(i)) return true;
                }
                return false;
            },
            start(track: Track, time: number, switching = false) {
                const id = ++generation;
                finished = false;
                pending = pending
                    .then(() => pump(track, time, switching, id))
                    .catch(error => {
                        if (generation === id && !signal.aborted) fail(error);
                    });
            },
        };
    }

    const images = createReader(picture);
    const sound = createReader(initial);
    let restoring = position > 0;
    element.addEventListener(
        'loadeddata',
        () => {
            restoring = false;
        },
        { once: true, signal },
    );
    element.addEventListener(
        'seeking',
        () => {
            const time = element.currentTime;
            const initialSeek = restoring && Math.abs(time - position) < 0.05;
            restoring = false;
            if (initialSeek) return;
            if (!images.contains(time)) images.start(picture, time);
            if (!sound.contains(time)) sound.start(current, time);
        },
        { signal },
    );
    images.start(picture, position);
    sound.start(initial, position);
    return next => {
        const id = ++request;
        if (next === currentIndex || signal.aborted) return;
        if (!tracks[next]) {
            rejected(currentIndex);
            return;
        }
        void prepare(tracks[next])
            .then(track => {
                if (signal.aborted || request !== id) return;
                if (track.mime !== current.mime && !SourceBuffer.prototype.changeType) throw new Error('Cannot switch audio codec');
                current = track;
                currentIndex = next;
                awaitingAudio = true;
                sound.start(track, element.readyState ? element.currentTime : position, true);
            })
            .catch(() => {
                if (!signal.aborted && request === id) rejected(currentIndex);
            });
    };
}
