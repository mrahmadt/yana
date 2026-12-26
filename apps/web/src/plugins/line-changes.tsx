import { useTranslation } from 'react-i18next';
import { lineDiff } from './line-diff';

// What a change of a text does: its new and gone lines, with a little of what stays around them.
export function LineChanges({ before, after }: { before: string; after: string }) {
  const { t } = useTranslation();
  return (
    <div className="plugin-diff">
      {lineDiff(before, after).map((line, n) => {
        const key = `${n} ${line.kind}`;
        if (line.kind === 'skipped')
          return (
            <p key={key} className="supporting">
              {t('plugins.update.skipped', { count: line.count })}
            </p>
          );
        if (line.kind === 'same')
          return (
            <p key={key} dir="auto">
              {line.text}
            </p>
          );
        const Mark = line.kind === 'new' ? 'ins' : 'del';
        return (
          <p key={key} className={`plugin-diff-${line.kind}`} dir="auto">
            {/* Its own direction: the words of the interface must not turn the line. */}
            <span className="visually-hidden" dir="auto">
              {t(`plugins.update.line.${line.kind}`)}
            </span>
            <Mark>{line.text}</Mark>
          </p>
        );
      })}
    </div>
  );
}
