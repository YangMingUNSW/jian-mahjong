import type { Action } from './engine/game';
import type { Projection } from './roomTable';

export interface RoomState {
  version: number;
  seat: number;
  table: Projection;
  moves: { action: Action }[];
}

export async function requestRoom(id: string, op = 'state', version = -1, index = 0): Promise<RoomState> {
  const key = sessionStorage.getItem(id);
  if (!key) {
    location.replace('/friends#' + encodeURIComponent(id));
    throw Error('请先入座');
  }
  const response = await fetch('/room', {method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({op,id,key,version,index}),signal:AbortSignal.timeout(7500)});
  const state = await response.json();
  if (!state.table) {
    if (state.error && response.ok) location.replace('/friends');
    throw Error(state.error || '座位已失效');
  }
  return state;
}

export function actionIndex(state: RoomState, action: Action) {
  return state.moves.findIndex(({action:a}) => {
    if (action.type !== a.type) return false;
    switch (action.type) {
      case 'discard': return a.type === 'discard' && a.tile === action.tile;
      case 'chi': return a.type === 'chi' && a.kinds.join() === action.kinds.join();
      case 'angang': case 'bugang': return 'kind' in a && a.kind === action.kind;
      case 'hu': case 'zimo': return !action.shape || ('shape' in a && a.shape === action.shape);
      default: return true;
    }
  });
}
