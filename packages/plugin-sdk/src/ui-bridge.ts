import type { PluginManifest } from './manifest.js';
import { PluginRuntimeError, type PluginUiMessage } from './sdk-types.js';

export const PLUGIN_IFRAME_SANDBOX = 'allow-scripts' as const;

export const PLUGIN_IFRAME_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:;" as const;

export interface IframeTargetLike {
  postMessage(message: unknown, targetOrigin: string): void;
}

export interface CreateIframeUiBridgeOptions {
  manifest: PluginManifest;
  target?: IframeTargetLike;
  onPluginMessage?: (message: PluginUiMessage) => void | Promise<void>;
  onHostOutbound?: (message: PluginUiMessage) => void;
}

export interface PluginUiBridge {
  readonly pluginId: string;
  readonly sandboxAttribute: typeof PLUGIN_IFRAME_SANDBOX;
  readonly cspHeader: typeof PLUGIN_IFRAME_CSP;
  attachTarget(target: IframeTargetLike): void;
  detachTarget(): void;
  postToIframe(type: string, payload?: unknown, requestId?: string): PluginUiMessage;
  handleIframeMessage(rawData: unknown): PluginUiMessage;
  onMessageToPlugin(
    handler: (message: PluginUiMessage) => void | Promise<void>
  ): () => void;
  buildSrcDocHtml(rawHtml: string): string;
  getMessageLog(): readonly PluginUiMessage[];
  dispose(): void;
}

export function buildIframeClientBridgeScript(pluginId: string): string {
  const safeId = JSON.stringify(pluginId);
  return `<script>
(function () {
  var PLUGIN_ID = ${safeId};
  var listeners = [];
  window.addEventListener('message', function (event) {
    var data = event && event.data;
    if (!data || typeof data !== 'object') return;
    if (data.channel !== 'plugin-ui' || data.pluginId !== PLUGIN_ID) return;
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](data); } catch (_) {}
    }
  });
  window.vectorUi = Object.freeze({
    pluginId: PLUGIN_ID,
    postMessage: function (type, payload, requestId) {
      window.parent.postMessage({
        channel: 'plugin-ui',
        pluginId: PLUGIN_ID,
        type: String(type),
        payload: payload,
        requestId: requestId,
        timestamp: Date.now()
      }, '*');
    },
    onMessage: function (cb) {
      if (typeof cb !== 'function') return function () {};
      listeners.push(cb);
      return function () {
        var idx = listeners.indexOf(cb);
        if (idx >= 0) listeners.splice(idx, 1);
      };
    }
  });
})();
</script>`;
}

export function createIframeUiBridge(
  options: CreateIframeUiBridgeOptions
): PluginUiBridge {
  const { manifest } = options;
  let target: IframeTargetLike | undefined = options.target;
  let disposed = false;
  const pluginListeners = new Set<(message: PluginUiMessage) => void | Promise<void>>();
  if (options.onPluginMessage) {
    pluginListeners.add(options.onPluginMessage);
  }
  const messageLog: PluginUiMessage[] = [];

  const assertUiPermission = (): void => {
    if (disposed) {
      throw new PluginRuntimeError(
        'INVALID_OPERATION',
        `UI bridge for plugin "${manifest.id}" has been disposed.`
      );
    }
    if (!manifest.permissions.includes('ui:panel')) {
      throw new PluginRuntimeError(
        'PERMISSION_DENIED',
        `Plugin "${manifest.id}" lacks required "ui:panel" permission.`
      );
    }
  };

  const recordMessage = (msg: PluginUiMessage): void => {
    messageLog.push(msg);
    if (messageLog.length > 200) {
      messageLog.shift();
    }
  };

  return {
    pluginId: manifest.id,
    sandboxAttribute: PLUGIN_IFRAME_SANDBOX,
    cspHeader: PLUGIN_IFRAME_CSP,

    attachTarget(nextTarget: IframeTargetLike): void {
      if (disposed) {
        throw new PluginRuntimeError(
          'INVALID_OPERATION',
          `Cannot attach target to disposed UI bridge "${manifest.id}".`
        );
      }
      target = nextTarget;
    },

    detachTarget(): void {
      target = undefined;
    },

    postToIframe(type: string, payload?: unknown, requestId?: string): PluginUiMessage {
      assertUiPermission();
      const msg: PluginUiMessage = {
        channel: 'plugin-ui',
        pluginId: manifest.id,
        type,
        ...(payload !== undefined ? { payload } : {}),
        ...(requestId !== undefined ? { requestId } : {}),
        timestamp: Date.now(),
      };
      recordMessage(msg);
      options.onHostOutbound?.(msg);
      if (target) {
        // Sandboxed iframe with allow-scripts (without allow-same-origin) has opaque "null" origin.
        target.postMessage(msg, '*');
      }
      return msg;
    },

    handleIframeMessage(rawData: unknown): PluginUiMessage {
      assertUiPermission();
      if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
        throw new PluginRuntimeError(
          'VALIDATION_ERROR',
          'Iframe message payload must be an object.'
        );
      }
      const obj = rawData as Record<string, unknown>;
      if (obj.channel !== undefined && obj.channel !== 'plugin-ui') {
        throw new PluginRuntimeError(
          'VALIDATION_ERROR',
          `Invalid UI bridge channel "${String(obj.channel)}".`
        );
      }
      if (obj.pluginId !== undefined && obj.pluginId !== manifest.id) {
        throw new PluginRuntimeError(
          'PERMISSION_DENIED',
          `Cross-plugin UI message rejected: expected "${manifest.id}", got "${String(obj.pluginId)}".`
        );
      }
      if (typeof obj.type !== 'string' || obj.type.length === 0) {
        throw new PluginRuntimeError(
          'VALIDATION_ERROR',
          'Iframe message must include a non-empty string "type".'
        );
      }

      const msg: PluginUiMessage = {
        channel: 'plugin-ui',
        pluginId: manifest.id,
        type: obj.type,
        ...(obj.payload !== undefined ? { payload: obj.payload } : {}),
        ...(typeof obj.requestId === 'string' ? { requestId: obj.requestId } : {}),
        timestamp: typeof obj.timestamp === 'number' ? obj.timestamp : Date.now(),
      };

      recordMessage(msg);
      for (const listener of pluginListeners) {
        void listener(msg);
      }
      return msg;
    },

    onMessageToPlugin(
      handler: (message: PluginUiMessage) => void | Promise<void>
    ): () => void {
      pluginListeners.add(handler);
      return () => {
        pluginListeners.delete(handler);
      };
    },

    buildSrcDocHtml(rawHtml: string): string {
      assertUiPermission();
      const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${PLUGIN_IFRAME_CSP}">`;
      const bridgeScript = buildIframeClientBridgeScript(manifest.id);

      let html = rawHtml;
      if (/<head[^>]*>/i.test(html)) {
        html = html.replace(/<head[^>]*>/i, (m) => `${m}\n${cspMeta}\n${bridgeScript}`);
      } else if (/<html[^>]*>/i.test(html)) {
        html = html.replace(/<html[^>]*>/i, (m) => `${m}\n<head>${cspMeta}\n${bridgeScript}</head>`);
      } else {
        html = `<!doctype html><html><head>${cspMeta}\n${bridgeScript}</head><body>${html}</body></html>`;
      }
      return html;
    },

    getMessageLog(): readonly PluginUiMessage[] {
      return messageLog;
    },

    dispose(): void {
      disposed = true;
      target = undefined;
      pluginListeners.clear();
    },
  };
}
