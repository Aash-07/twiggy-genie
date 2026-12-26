/**
 * A deliberately narrow reader for approving or declining the summary on screen.
 * The whole message must be an approval. Anything with a condition, a question,
 * a number or a quotation is treated as something else.
 */
const YES = String.raw`(?:y|yes|yess+|yeah|yep|yup|ya|ok|okay|okey|sure|confirm(?:ed)?|approved?|haa?n+|ha|ji|bilkul|हाँ|हां|जी|👍|✅)`;
const GO = String.raw`(?:confirm(?: karo| kar do| it| the order)?|go ahead|do it|place it|place (?:the|my|this) order|order (?:it|this|kar ?do|karo)|kar ?do|kardo|krdo|kar dijiye|karo|book it|thee?k hai|sahi hai|that's (?:fine|right|correct)|(?:looks|sounds) good|ठीक है|कर दो|करो)`;
/** Courtesy words may accompany an approval. On their own they approve nothing. */
const POLITE = String.raw`(?:please|pls|ji|thanks|thank you|bhai|yaar)`;
const APPROVE = new RegExp(String.raw`^(?!ha(?: ha)+$)(?:${POLITE} )*(?:${YES}|${GO})(?: (?:${YES}|${GO}|${POLITE}))*$`, 'u');

const DECLINE = new RegExp(
  String.raw`^(?:${POLITE} )*(?:(?:no|nope|nah|n|nahi+n?|nhi|cancel|stop|नहीं|मत करो|मत)(?: (?:no|please|thanks|thank you|cancel|it|that|this|don't|do not|order|karo|nahi|mat|stop|yaar|bhai))*|(?:order )?mat (?:karo|kar|karna)|(?:order |abhi )?nahi (?:karna|chahiye|karo)|don't(?: (?:order|do|place)(?: it| that| this)?)?|do not (?:order|place)(?: it| that| this)?|not now|never ?mind|forget it|leave it|rehne do|chh?odo|cancel (?:it|this|that|karo|kar do)|band karo)$`,
  'u',
);

export type Answer = 'approve' | 'decline' | 'other';

export function readAnswer(raw: string): Answer {
  const text = raw.normalize('NFKC').toLowerCase().replace(/[’‘]/g, "'").trim();
  // A quoted yes, a question, or anything with a number is not an approval.
  if (text.length > 60 || /["“”?«»\d₹]|'[^']+'/u.test(text)) return 'other';
  const plain = text.replace(/[.,!;:~\-–—]+/gu, ' ').replace(/[\u{1F3FB}-\u{1F3FF}]|\u{FE0F}/gu, '').replace(/\s+/g, ' ').trim();
  if (DECLINE.test(plain)) return 'decline';
  if (APPROVE.test(plain)) return 'approve';
  return 'other';
}
