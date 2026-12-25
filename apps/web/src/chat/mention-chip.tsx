import { Link } from 'react-router';
import { firstWord, type Mentionable, mentionPieces } from './mentions';

export function MentionPictures({ member }: { member: Mentionable }) {
  return (
    <span className="mention-pictures">
      {member.pictures.map((src) => (
        <img key={src} src={src} alt="" />
      ))}
    </span>
  );
}

// A name in a message: the assistant's picture and its name, which open its page. `text`: the name as it was written,
// with its "@", which is copied and read aloud but not seen. The message box draws the same in message-box.tsx.
export function MentionChip({ member, text }: { member: Mentionable; text: string }) {
  const [first, rest] = firstWord(text.slice(1));
  const inside = (
    <>
      <span className="mention-start">
        <MentionPictures member={member} />
        <span className="mention-at">@</span>
        {first}
      </span>
      {rest}
    </>
  );
  return member.page ? (
    <Link className="mention-chip" to={member.page}>
      {inside}
    </Link>
  ) : (
    <span className="mention-chip">{inside}</span>
  );
}

// What the person wrote, with the names in it as chips.
export function WithMentions({ text, team, start }: { text: string; team: Mentionable[]; start: boolean }) {
  let at = 0;
  return mentionPieces(text, team, start).map((piece) => {
    const key = at;
    at += piece.text.length;
    return piece.member ? <MentionChip key={key} member={piece.member} text={piece.text} /> : piece.text;
  });
}
