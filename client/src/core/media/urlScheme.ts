import type { URLSchemeInfo } from '../../../../api';

export function isAppleMobileDevice(): boolean {
    const userAgent = navigator.userAgent;
    return /iPad|iPhone|iPod/i.test(userAgent) || (/Macintosh/i.test(userAgent) && 'ontouchend' in document);
}

export function getPlatformURLScheme(schemes: URLSchemeInfo): string | undefined {
    if (isAppleMobileDevice()) return schemes.ios;
    if (/Android/i.test(navigator.userAgent)) return schemes.android;
    if (/Macintosh/i.test(navigator.userAgent)) return schemes.mac;
    if (/Windows/i.test(navigator.userAgent)) return schemes.win;
    return undefined;
}

export function buildURLScheme(scheme: string, path: string, filename: string): string {
    const protocol = window.location.protocol.replace(':', '');
    const rawAddress = `${window.location.host}${path}`;
    const address = /vlc-x-callback/.test(scheme) ? encodeURIComponent(rawAddress) : rawAddress;
    const template = /Windows/i.test(navigator.userAgent) ? scheme.replace(/PROTOCOL:\/\/ADDRESS/g, `${protocol}%3A//${address}`) : scheme;
    return template
        .replace(/PROTOCOL/g, protocol)
        .replace(/ADDRESS/g, address)
        .replace(/FILENAME/g, filename);
}
