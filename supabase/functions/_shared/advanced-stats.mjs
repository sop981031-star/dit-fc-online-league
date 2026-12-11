// Transient private capture payload. Keep every status key, including unapproved metrics.
export function projectAdvancedSource(side) {
  if (!Array.isArray(side?.player) || side.player.length < 1 || side.player.length > 30) return null;
  return side.player.map(player => ({
    spId: player?.spId,
    spPosition: player?.spPosition,
    spGrade: player?.spGrade,
    status: player?.status,
  }));
}
