/**
 * Pure benchmark move scoring.
 */

/**
 * Scores a single benchmark move record against its fixed position metadata.
 * A failed move (finalCell === null) scores false on all "played" and isOptimal fields.
 *
 * @param {{
 *   optimalMoves: number[],
 *   winningMoves: number[],
 *   blockingMoves: number[]
 * }} position
 * @param {{ finalCell: number | null }} moveRecord
 * @returns {{
 *   isOptimal: boolean,
 *   hadWinningMove: boolean,
 *   playedWinningMove: boolean,
 *   hadBlockingMove: boolean,
 *   playedBlockingMove: boolean
 * }}
 */
export function scoreMove(position, moveRecord) {
  const hadWinningMove = position.winningMoves.length > 0;
  const hadBlockingMove = position.blockingMoves.length > 0;
  const cell = moveRecord.finalCell;

  if (cell === null || cell === undefined) {
    return {
      isOptimal: false,
      hadWinningMove,
      playedWinningMove: false,
      hadBlockingMove,
      playedBlockingMove: false,
    };
  }

  return {
    isOptimal: position.optimalMoves.includes(cell),
    hadWinningMove,
    playedWinningMove: position.winningMoves.includes(cell),
    hadBlockingMove,
    playedBlockingMove: position.blockingMoves.includes(cell),
  };
}
