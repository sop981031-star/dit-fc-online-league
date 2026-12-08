// Position 0 identifies a GK appearance. The substitute slot is excluded.
// Preserve every position-0 record for review when the side contains multiple GKs.
export function projectGoalkeepers(side) {
  if (!Array.isArray(side?.player)) return null;
  return side.player.filter(player => player.spPosition === 0).map(player => {
    const {spId, status} = player;
    const defending = status?.defending;
    const rating = status?.spRating;
    return {
      sp_id: Number.isSafeInteger(spId) && spId > 0 ? spId : null,
      defending: Number.isSafeInteger(defending) && defending >= 0 ? defending : null,
      rating: Number.isFinite(rating) && rating >= 0 && rating <= 10 ? rating : null
    };
  });
}
