import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StoreState, WatchedAsset } from './types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

export const SEED_ASSETS: WatchedAsset[] = [
  {
    id: 'mainnet:USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    network: 'mainnet',
    code: 'USDC',
    issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    label: 'Circle USD Coin',
    governanceProfile: 'regulated',
    addedAt: new Date().toISOString(),
  },
  {
    id: 'mainnet:EURC:GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2',
    network: 'mainnet',
    code: 'EURC',
    issuer: 'GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2',
    label: 'Circle Euro Coin',
    governanceProfile: 'regulated',
    addedAt: new Date().toISOString(),
  },
  {
    id: 'mainnet:yUSDC:GDGTVWSM4MGS4T7Z6W4RPWOCHE2I6RDFCIFZGS3DOA63LWQTRNZNTTFF',
    network: 'mainnet',
    code: 'yUSDC',
    issuer: 'GDGTVWSM4MGS4T7Z6W4RPWOCHE2I6RDFCIFZGS3DOA63LWQTRNZNTTFF',
    label: 'UltraStellar yUSDC',
    governanceProfile: 'regulated',
    addedAt: new Date().toISOString(),
  },
  {
    id: 'mainnet:AQUA:GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA',
    network: 'mainnet',
    code: 'AQUA',
    issuer: 'GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA',
    label: 'Aquarius Governance',
    governanceProfile: 'permissionless',
    addedAt: new Date().toISOString(),
  },
  {
    id: 'mainnet:SHX:GDSTRSHXHGJ7ZIVRBXEYE5Q74XUVCUSEKEBR7UCHEUUEK72N7I7KJ6JH',
    network: 'mainnet',
    code: 'SHX',
    issuer: 'GDSTRSHXHGJ7ZIVRBXEYE5Q74XUVCUSEKEBR7UCHEUUEK72N7I7KJ6JH',
    label: 'Stronghold SHX',
    governanceProfile: 'regulated',
    addedAt: new Date().toISOString(),
  },
  {
    id: 'testnet:USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    network: 'testnet',
    code: 'USDC',
    issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    label: 'Circle Testnet USDC',
    governanceProfile: 'regulated',
    addedAt: new Date().toISOString(),
  },
];

function createDefaultState(): StoreState {
  return {
    assets: [...SEED_ASSETS],
    snapshots: {},
    history: {},
    alerts: [],
    seats: [],
    latestLedgers: {
      mainnet: 0,
      testnet: 0,
    },
    lastTickAt: {
      mainnet: null,
      testnet: null,
    },
    sandbox: null,
  };
}

export function loadState(): StoreState {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(STATE_FILE)) {
      const initial = createDefaultState();
      saveState(initial);
      return initial;
    }
    const raw = fs.readFileSync(STATE_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as StoreState;
    if (!parsed.assets || parsed.assets.length === 0) {
      parsed.assets = [...SEED_ASSETS];
    }
    parsed.snapshots ||= {};
    parsed.history ||= {};
    parsed.alerts ||= [];
    parsed.seats ||= [];
    parsed.latestLedgers ||= { mainnet: 0, testnet: 0 };
    parsed.lastTickAt ||= { mainnet: null, testnet: null };
    return parsed;
  } catch {
    return createDefaultState();
  }
}

export function sanitizeStateForDisk(state: StoreState): StoreState {
  if (!state.sandbox) return state;
  const { issuerSecret: _i, holderSecret: _h, ...safeSandbox } = state.sandbox;
  return {
    ...state,
    sandbox: safeSandbox,
  };
}

export function saveState(state: StoreState, targetFile = STATE_FILE): void {
  const dir = path.dirname(targetFile);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const safeState = sanitizeStateForDisk(state);
  const tmpFile = `${targetFile}.${process.pid}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(safeState, null, 2), 'utf-8');
  fs.renameSync(tmpFile, targetFile);
}
