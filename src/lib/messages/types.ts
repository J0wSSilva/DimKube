/** A text, or the two forms of a text that depends on a count (`one` only when the count is 1). */
export type Message = string | { one: string; other: string };
