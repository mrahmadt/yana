import type { ManagedPolicy, SkillInput } from '@app/contracts';
import { useTranslation } from 'react-i18next';
import { Disclosure } from '../components/overlay';

export function ManagedSkills({
  policy,
  skills,
  choice,
}: {
  policy: ManagedPolicy;
  skills: SkillInput[];
  choice?: {
    assigned: boolean;
    allowed?: string[];
    selected: string[];
    busy: boolean;
    change: (names: string[]) => void;
  };
}) {
  const { t } = useTranslation();
  const roles = policy.companion?.skills;
  if (!roles) return null;
  return (
    <section className="stack">
      <h2>{t('plugins.package.skills')}</h2>
      {Object.values(roles).includes('required') && <p className="supporting">{t('plugins.managed.requiredHelp')}</p>}
      {skills.map(({ name, description, instructions }) => {
        const role = choice?.assigned && roles[name] === 'recommended' ? 'optional' : roles[name];
        if (!role) return null;
        const checked = choice?.selected.includes(name);
        const title = (
          <>
            <code className="plugin-tool">{name}</code> · {t(`plugins.managed.${role}`)}
          </>
        );
        return (
          <div key={name} className="stack-8">
            {choice && role !== 'required' ? (
              <label className="choice">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={choice.busy || choice.allowed?.includes(name) === false}
                  onChange={() =>
                    choice.change(checked ? choice.selected.filter((id) => id !== name) : [...choice.selected, name])
                  }
                />
                <span>{title}</span>
              </label>
            ) : (
              <span className="label">{title}</span>
            )}
            <p className="supporting" dir="auto">
              {description}
            </p>
            <Disclosure label={t('plugins.skill.instructions')} startOpen={role === 'required'}>
              <p className="plugin-instructions" dir="auto">
                {instructions}
              </p>
            </Disclosure>
          </div>
        );
      })}
    </section>
  );
}
