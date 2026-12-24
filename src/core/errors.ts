/**
 * Something the user or the model can fix, such as a wrong name or a missing
 * setting. The message is shown as it is, so say what to do next.
 */
export class UserError extends Error {
  override name = 'UserError';
}
