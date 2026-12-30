// Compare Coach "Quiz me" streak, kept in achievements.compareQuiz (Dec 29, 2026; optional, no version bump).

export type QuizStats = { streak: number; best: number; answered: number; correct: number };
export const EMPTY_QUIZ: QuizStats = { streak: 0, best: 0, answered: 0, correct: 0 };

export function quizStatsOf(achievements: unknown): QuizStats {
  const q = (achievements as { compareQuiz?: Partial<QuizStats> } | null)?.compareQuiz;
  if (!q || typeof q !== "object") return { ...EMPTY_QUIZ };
  const n = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? Math.min(v, 100_000) : 0);
  return { streak: n(q.streak), best: n(q.best), answered: n(q.answered), correct: n(q.correct) };
}

export function nextQuizStats(stats: QuizStats, correct: boolean): QuizStats {
  const streak = correct ? stats.streak + 1 : 0;
  return { streak, best: Math.max(stats.best, streak), answered: stats.answered + 1, correct: stats.correct + (correct ? 1 : 0) };
}

