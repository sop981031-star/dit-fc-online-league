// Keep only the fields needed to reconstruct the match's scoring sequence.
export function projectTimelineSource(side) {
  if (!Array.isArray(side?.shootDetail)) return null;
  const {goalTotal, goalTotalDisplay, ownGoal, shootOutScore} = side.shoot ?? {};
  return {
    shoot: {goalTotal, goalTotalDisplay, ownGoal, shootOutScore},
    shootDetail: side.shootDetail.map(shot => shot && ({
      goalTime: shot.goalTime,
      result: shot.result,
      spId: shot.spId,
      assist: shot.assist,
      assistSpId: shot.assistSpId
    }))
  };
}
