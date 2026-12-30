import type { ToolCall } from '@app/contracts';

// What a call left running in the background, if it did.
export const backgroundOf = (call: ToolCall) => call.ask?.background ?? call.computer?.job ?? call.video;

// A call that was not allowed (denied, stopped, replaced by a message, expired) is not an error. So is an assistant
// that the person chose not to wait for. A server may finish its call though the person declined its question.
export const wasRefused = (call: ToolCall): boolean =>
  Boolean(
    (call.approval?.decision &&
      !(call.approval.question && call.status === 'done') &&
      call.approval.decision !== 'allowed' &&
      call.approval.decision !== 'always') ||
      call.ask?.left ||
      backgroundOf(call)?.state === 'stopped',
  );

// A command that ran but did not succeed is a failure too, though the reply goes on.
export const hasFailed = (call: ToolCall): boolean => {
  if (wasRefused(call) || call.status === 'running') return false;
  const command = call.computer;
  return call.status === 'failed' || Boolean(command && !command.job && (command.exitCode !== 0 || command.ended));
};

// A call that never folds: a card, or something that the person may want to see or act on. `showsPictures`: the pictures
// of its page are open under its line.
const staysInView = (call: ToolCall, showsPictures: boolean): boolean =>
  showsPictures ||
  call.status === 'waiting' ||
  backgroundOf(call)?.state === 'running' ||
  (call.name === 'screen_look' && Boolean(call.screenPicture)) ||
  Boolean(
    call.aboutYou ||
      call.pluginSuggestion ||
      call.skillSuggestion ||
      call.skillRemoval ||
      call.proposal ||
      call.ask ||
      call.reminder ||
      call.pluginView ||
      call.computerNote,
  );

// The calls of one place in a reply, in their order: two or more plain ones in a row fold into one line.
export function foldSteps(calls: ToolCall[], showsPictures: (call: ToolCall) => boolean): ToolCall[][] {
  const groups: ToolCall[][] = [];
  let folding = false;
  for (const call of calls) {
    const stays = staysInView(call, showsPictures(call));
    if (folding && !stays) groups.at(-1)?.push(call);
    else groups.push([call]);
    folding = !stays;
  }
  return groups;
}
