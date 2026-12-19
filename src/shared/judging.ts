export function isCorrectChoice(selected: string | null, answer: string) {
  return selected === answer
}

export function validChoices(answer: string, choices: string[]) {
  return choices.length >= 2 && new Set(choices).size === choices.length && choices.some(choice => isCorrectChoice(choice, answer))
}
