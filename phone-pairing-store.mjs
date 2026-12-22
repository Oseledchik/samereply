import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { readSecret, writeSecret } from './credentials.mjs';
import { MAX_PAIRED_DEVICES, sanitizeDeviceName, normalizeDeviceType } from './remote/pairing-session.mjs';

export const MAX_EVENTS = 20;
const STORE_VERSION = 1;
const ALLOWED_EVENTS = new Set(['paired', 'connected', 'disconnected', 'revoked', 'rejected', 'expired']);

function emptyState() {
  return { v: STORE_VERSION, pairs: [], events: [], preventSleep: false };
}

function sanitizeEvent(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (!ALLOWED_EVENTS.has(entry.event)) return null;
  const at = typeof entry.at === 'string' ? entry.at : new Date(0).toISOString();
  const device = sanitizeDeviceName(entry.device, 'phone');
  return { at, device, event: entry.event };
}

function sanitizePair(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.id !== 'string' || !entry.id || typeof entry.relay !== 'string') return null;
  if (!entry.pairing || typeof entry.pairing !== 'object' || entry.pairing.side !== 'desktop') return null;
  const deviceType = normalizeDeviceType(entry.deviceType);
  return {
    id: entry.id,
    name: sanitizeDeviceName(entry.name, deviceType),
    deviceType,
    relay: entry.relay,
    pairedAt: typeof entry.pairedAt === 'string' ? entry.pairedAt : new Date(0).toISOString(),
    pairing: {
      pair: entry.pairing.pair,
      side: 'desktop',
      ownToken: entry.pairing.ownToken,
      peerHash: entry.pairing.peerHash,
      pairingKey: entry.pairing.pairingKey,
    },
  };
}

function normalizeState(raw) {
  if (!raw || typeof raw !== 'object' || raw.v !== STORE_VERSION) {
    throw new Error('PHONE_STORE_INVALID');
  }
  const pairs = Array.isArray(raw.pairs) ? raw.pairs.map(sanitizePair).filter(Boolean) : [];
  const events = Array.isArray(raw.events) ? raw.events.map(sanitizeEvent).filter(Boolean).slice(-MAX_EVENTS) : [];
  const preventSleep = typeof raw.preventSleep === 'boolean' ? raw.preventSleep : false;
  return { v: STORE_VERSION, pairs, events, preventSleep };
}

export function createPhonePairingStore({ file, codec, now = Date.now } = {}) {
  if (!file) throw new Error('PHONE_STORE_FILE_REQUIRED');

  function ensureDir() {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  }

  return {
    file,
    checkAvailable() {
      if (!codec) return;
      codec.seal('check');
    },
    load() {
      let text;
      try {
        text = readSecret(file, codec);
      } catch (error) {
        if (error.code === 'ENOENT') return emptyState();
        throw error;
      }
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error('PHONE_STORE_INVALID');
      }
      return normalizeState(parsed);
    },
    save(state) {
      const normalized = normalizeState(state);
      if (normalized.pairs.length > MAX_PAIRED_DEVICES) {
        throw new Error('LIMIT_REACHED');
      }
      ensureDir();
      writeSecret(file, JSON.stringify(normalized), codec);
      return normalized;
    },
    appendEvent(state, { device, event }) {
      if (!ALLOWED_EVENTS.has(event)) return state;
      const entry = {
        at: new Date(now()).toISOString(),
        device: sanitizeDeviceName(device, 'phone'),
        event,
      };
      const events = [...state.events, entry].slice(-MAX_EVENTS);
      return { ...state, events };
    },
  };
}
