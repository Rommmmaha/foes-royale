// Pure client-side view-model helpers (no DOM, no sockets) so drop/end screens are unit-testable.

import { AUTO_DROP_MS, END_MS } from '../shared/config';

export interface DropUiModel {
  title: string;
  sub: string;
  timerLabel: string;
  timerText: string;
  urgent: boolean;
  choiceText: string;
  confirmLabel: string;
  confirmEnabled: boolean;
  waitVisible: boolean;
  waitStatus: string;
}

export interface EndUiModel {
  win: boolean;
  title: string;
  sub: string;
  stats: { label: string; value: string }[];
  timerText: string;
  progress: number;
}

export function formatTime(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export interface DropModelInput {
  mode: 'lobby' | 'choosing';
  now: number;
  dropSeenAt: number;
  waitForPlayers: boolean;
  ownMatchMs: number;
  marker: { x: number; y: number } | null;
  confirmed: boolean;
  netOpen: boolean;
}

export function buildDropModel(i: DropModelInput): DropUiModel {
  const soloWaiting = i.mode === 'lobby' && i.waitForPlayers && i.ownMatchMs <= 0;
  let timerMs: number;
  let timerLabel: string;
  let title: string;
  let sub: string;
  let confirmLabel: string;
  if (i.mode === 'lobby') {
    timerMs = i.ownMatchMs;
    title = 'Choose your drop spot';
    if (soloWaiting) {
      timerLabel = 'Waiting for players';
      sub = 'You are the only player here — the match will start when someone else joins. Uncheck Wait for players to play with bots.';
    } else {
      timerLabel = 'Match starts in';
      sub = 'Click the island or move with WASD/arrows, then lock in. The match starts as soon as every player is locked in. No pick = random spot. Keys: R = random · Enter = confirm.';
    }
    confirmLabel = i.confirmed ? 'Locked in ✓' : 'Lock in drop spot';
  } else {
    timerMs = Math.max(0, AUTO_DROP_MS - (i.now - i.dropSeenAt));
    timerLabel = 'Auto-drop in';
    title = 'Drop in now!';
    sub = 'You joined mid-match. Click the map or use WASD/arrows to pick a landing spot and jump. Keys: R = random · Enter = confirm.';
    confirmLabel = 'Drop now!';
  }
  let choiceText: string;
  if (i.marker) {
    const gx = Math.round(i.marker.x);
    const gy = Math.round(i.marker.y);
    choiceText = i.confirmed && i.mode === 'lobby'
      ? `Locked in at (${gx}, ${gy})`
      : `Drop spot: (${gx}, ${gy})${i.mode === 'lobby' ? '' : ' — confirm to jump'}`;
  } else {
    choiceText = i.mode === 'lobby'
      ? 'No spot picked yet — click the map, or we will pick a random one.'
      : 'No spot picked yet — click the map or hit Random spot.';
  }
  return {
    title, sub, timerLabel, timerText: timerMs <= 0 ? '0:00' : formatTime(timerMs),
    urgent: !soloWaiting && timerMs <= 4000,
    choiceText, confirmLabel,
    confirmEnabled: !!i.marker && i.netOpen && !(i.mode === 'lobby' && i.confirmed),
    waitVisible: i.mode === 'lobby',
    waitStatus: soloWaiting ? 'Waiting for another player…' : '',
  };
}

export interface EndModelInput {
  win: boolean;
  winTeam: string;
  wid: number;
  displayWinner: string; // already formatted via displayNameFor()
  kills: number;
  played: boolean;
  placement: number;
  actors: number;
  yourKills: number;
  dealt: number;
  survivedMs: number;
  matchMs: number;
  careerWins: number;
  careerKills: number;
}

export function buildEndModel(e: EndModelInput): EndUiModel {
  const title = e.win ? 'VICTORY' : 'GAME OVER';
  const sub = e.win
    ? e.winTeam ? `Team ${e.winTeam} finished 1st` : 'You finished 1st'
    : e.wid !== 0
      ? `${e.displayWinner} wins — ${e.kills} ${e.kills === 1 ? 'kill' : 'kills'}`
      : 'The storm took everyone';
  const stats = e.played
    ? [
      { label: 'Placement', value: e.placement > 0 ? `#${e.placement} of ${e.actors}` : '—' },
      { label: 'Kills', value: String(e.yourKills) },
      { label: 'Damage dealt', value: String(e.dealt) },
      { label: 'Survived', value: formatTime(e.survivedMs) },
    ]
    : [
      { label: 'Kills', value: '0' },
      { label: 'Career wins', value: String(e.careerWins) },
      { label: 'Career kills', value: String(e.careerKills) },
    ];
  return {
    win: e.win,
    title,
    sub: e.played ? sub : `${sub} · spectated`,
    stats,
    timerText: formatTime(e.matchMs),
    progress: 1 - Math.min(1, Math.max(0, e.matchMs / END_MS)),
  };
}
