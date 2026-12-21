// noVNC 1.7.0 ships JavaScript only: the part of its RFB class that Yana uses.
declare module '@novnc/novnc' {
  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, url: string, options?: { credentials?: { password?: string } });
    viewOnly: boolean;
    scaleViewport: boolean;
    background: string;
    disconnect(): void;
    clipboardPasteFrom(text: string): void;
  }
}
