import {
  type AssistantView,
  GROUP_MEMBERS_MAX,
  GROUP_MEMBERS_MIN,
  GROUP_PURPOSE_MAX,
  type GroupView,
  type SpaceView,
} from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { Check, Folder, Pencil, Trash2 } from 'lucide-react';
import { type FormEvent, lazy, Suspense, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router';
import { api, errorText } from '../api';
import { ChatView, type GroupChat } from '../chat/chat-view';
import type { ComputerTab, ScreenFor } from '../chat/needs-you-card';
import { useChat } from '../chat/use-chat';
import { AssistantMark } from '../components/kite';
import { Loading } from '../components/loading';
import { ConfirmDialog, Dialog, RowMenu } from '../components/overlay';
import { PageHead } from '../components/page-head';
import { LoadProblem } from '../components/page-state';
import { Button, Field, Notice } from '../components/ui';
import { i18n } from '../i18n';
import { commaList, isolate } from '../i18n/format';
import { useAssistants, useGroups } from './data';
import { useSavedMarks } from './saved-replies';
import type { ShellContext } from './shell';
import { FirstSpace } from './shell';

const ScreenPanel = lazy(() => import('../chat/screen-panel').then((module) => ({ default: module.ScreenPanel })));

// A group's members as small kites, one beside the other. They show who is in it, not what each is doing.
function GroupMarks({ members }: { members: AssistantView[] }) {
  return (
    <span className="group-marks marks-compact">
      {members.map((member) => (
        <AssistantMark key={member.id} assistant={{ ...member, newest: null }} size="small" />
      ))}
    </span>
  );
}

// Names in a sentence, as the interface's language joins them: "You, Nora and Wren".
const listOf = (names: string[]) =>
  new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(names.map(isolate));

// What the group is for: a few lines that every assistant in it reads.
function PurposeField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { t } = useTranslation();
  return (
    <Field label={t('groups.new.purpose')} hint={t('groups.new.purposeHint')}>
      {(props) => (
        <textarea
          {...props}
          className="textarea"
          rows={3}
          maxLength={GROUP_PURPOSE_MAX}
          placeholder={t('groups.new.purposePlaceholder')}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  );
}

// The space's assistants to choose a group's from, in the order chosen.
function AssistantChoices({
  list,
  chosen,
  onChange,
  disabled,
}: {
  list: AssistantView[];
  chosen: string[];
  onChange: (ids: string[]) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  return (
    <fieldset className="plain-fieldset stack-8" disabled={disabled}>
      <legend className="label">
        {t('groups.new.assistants')}{' '}
        <span className="supporting">
          {t('groups.new.assistantsHint', { min: GROUP_MEMBERS_MIN, max: GROUP_MEMBERS_MAX })}
        </span>
      </legend>
      <div className="face-cards">
        {list.map((assistant) => {
          const on = chosen.includes(assistant.id);
          return (
            <label key={assistant.id} className="face-card">
              <input
                type="checkbox"
                className="visually-hidden"
                checked={on}
                disabled={!on && chosen.length >= GROUP_MEMBERS_MAX}
                onChange={() => onChange(on ? chosen.filter((id) => id !== assistant.id) : [...chosen, assistant.id])}
              />
              <span className="face-card-check">{on && <Check size={14} aria-hidden="true" />}</span>
              <AssistantMark assistant={{ ...assistant, newest: null }} size="large" />
              <bdi className="face-card-name">{assistant.name}</bdi>
              {assistant.about.trim() && (
                <span className="supporting face-card-about" dir="auto">
                  {assistant.about.trim().split('\n')[0]}
                </span>
              )}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

// A new group: who is in it, its name and what it is for, and the group as it will be with Create beside it.
export function NewGroupPage() {
  const { t } = useTranslation();
  const { space } = useOutletContext<ShellContext>();
  const assistants = useAssistants(space?.id);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [purpose, setPurpose] = useState('');
  // In the order chosen: the first answers a new group's first message that names no one.
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!space) return <FirstSpace />;
  if (assistants.isPending) return <Loading label={t('sidebar.loadingAssistants')} page />;
  const list = assistants.data ?? [];
  const members = chosen.flatMap((id) => list.find((assistant) => assistant.id === id) ?? []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const group = await api<GroupView>('POST', `/api/spaces/${space.id}/groups`, {
        name: name.trim(),
        purpose: purpose.trim(),
        assistantIds: chosen,
      });
      await queryClient.invalidateQueries({ queryKey: ['groups', space.id] });
      navigate(`/s/${space.id}/g/${group.id}`);
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };

  return (
    <div className="page stack-24">
      <PageHead title={t('groups.new.title')} intro={t('groups.new.intro')} />
      {list.length < GROUP_MEMBERS_MIN ? (
        <Notice>
          <p>{t('groups.new.tooFew')}</p>
          <Link to={`/s/${space.id}/new-assistant`}>{t('groups.new.newAssistant')}</Link>
        </Notice>
      ) : (
        <form className="stack-24" onSubmit={submit} noValidate>
          <AssistantChoices list={list} chosen={chosen} onChange={setChosen} disabled={busy} />
          <Field label={t('groups.new.name')}>
            {(props) => (
              <input
                {...props}
                className="input"
                maxLength={80}
                placeholder={t('groups.new.namePlaceholder')}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            )}
          </Field>
          <PurposeField value={purpose} onChange={setPurpose} />
          {error && <Notice tone="error">{error}</Notice>}
          <div className="group-preview">
            {members.length > 0 && <GroupMarks members={members} />}
            <span className="group-preview-words">
              <bdi className="label">{name.trim() || t('groups.new.unnamed')}</bdi>
              <span className="supporting" role="status">
                {members.length < GROUP_MEMBERS_MIN
                  ? t('groups.new.chooseMore', { min: GROUP_MEMBERS_MIN })
                  : name.trim()
                    ? listOf([t('groups.new.you'), ...members.map((member) => member.name)])
                    : t('groups.new.needsName')}
              </span>
            </span>
            <span className="row">
              <Button variant="quiet" onClick={() => navigate(-1)}>
                {t('common.cancel')}
              </Button>
              <Button
                type="submit"
                variant="primary"
                busy={busy}
                disabled={!name.trim() || members.length < GROUP_MEMBERS_MIN}
              >
                {t('groups.new.create')}
              </Button>
            </span>
          </div>
        </form>
      )}
    </div>
  );
}

export function GroupPage() {
  const { t } = useTranslation();
  const { groupId = '' } = useParams();
  const { me, space } = useOutletContext<ShellContext>();
  const groups = useGroups(space?.id);
  const assistants = useAssistants(space?.id);
  if (!space) return <FirstSpace />;
  if (groups.isPending || assistants.isPending) return <Loading shape="chat" label={t('groups.loading')} page />;
  const group = groups.data?.find((each) => each.id === groupId);
  if (!group)
    return (
      <LoadProblem
        error={groups.error}
        gone={t('groups.gone')}
        whole
        busy={groups.isFetching}
        onRetry={() => void groups.refetch()}
      />
    );
  return (
    <GroupChatPage
      key={`${me.user.id}:${space.id}:${group.id}`}
      group={group}
      space={space}
      assistants={assistants.data ?? []}
    />
  );
}

function GroupChatPage({
  group,
  space,
  assistants,
}: {
  group: GroupView;
  space: SpaceView;
  assistants: AssistantView[];
}) {
  const { t } = useTranslation();
  const { drawerButton, me } = useOutletContext<ShellContext>();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const chat = useChat(group.id, space.id, me.user.id, true);
  const saved = useSavedMarks({ userId: me.user.id, spaceId: space.id });
  const [screen, setScreen] = useState<{ assistantId: string; needsYou?: ScreenFor; view?: ComputerTab } | null>(null);
  // Its members as the space lists them now, in the group's order; one that was deleted is not among them. `former`:
  // the space's other assistants, whose earlier replies here keep their names.
  const shown: GroupChat = useMemo(
    () => ({
      id: group.id,
      name: group.name,
      spaceId: group.spaceId,
      members: group.members.flatMap((id) => assistants.find((assistant) => assistant.id === id) ?? []),
      former: assistants.filter((assistant) => !group.members.includes(assistant.id)),
      read: group.read,
      openScreen: (assistantId, needsYou, view) => setScreen({ assistantId, needsYou, view }),
    }),
    [group, assistants],
  );
  const watched = screen && shown.members.find((member) => member.id === screen.assistantId && member.computerOn);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const names = commaList(shown.members.map((member) => member.name));

  const remove = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await api('DELETE', `/api/groups/${group.id}`);
      await queryClient.invalidateQueries({ queryKey: ['groups', space.id] });
      navigate(`/s/${space.id}`, { replace: true });
    } catch (cause) {
      setProblem(errorText(cause));
      setBusy(false);
      setDeleting(false);
    }
  };

  return (
    <>
      <header className="page-head chat-head">
        {drawerButton}
        <GroupMarks members={shown.members} />
        <div className="chat-title">
          <h1>{group.name}</h1>
          <div className="supporting chat-subtitle">
            <span className="nav-name">{names}</span>
          </div>
        </div>
        <span className="supporting">{names}</span>
        <span className="grow" />
        <RowMenu
          label={t('pages.optionsFor', { name: group.name })}
          items={[
            {
              label: t('pages.tabs.files'),
              icon: <Folder size={18} aria-hidden="true" />,
              onSelect: () => navigate(`/s/${group.spaceId}/g/${group.id}/files`),
            },
            {
              label: t('groups.edit.action'),
              icon: <Pencil size={18} aria-hidden="true" />,
              onSelect: () => setEditing(true),
            },
            {
              label: t('groups.delete.action'),
              icon: <Trash2 size={18} aria-hidden="true" />,
              danger: true,
              onSelect: () => setDeleting(true),
            },
          ]}
        />
      </header>
      {problem && <Notice tone="error">{problem}</Notice>}
      {saved.isError && !saved.data && (
        <Notice tone="error">
          <p>{t('savedReplies.loadFailed')}</p>
          <Button onClick={() => void saved.refetch()} busy={saved.isFetching}>
            {t('chat.tryAgain')}
          </Button>
        </Notice>
      )}
      {watched && (
        <Suspense fallback={null}>
          <ScreenPanel
            key={screen.needsYou?.id ?? screen.assistantId}
            assistant={watched}
            open
            needsYou={screen.needsYou}
            view={screen.view}
            onClose={() => setScreen(null)}
          />
        </Suspense>
      )}
      <ChatView group={shown} marks={saved.data} chat={chat} />
      {editing && <EditGroup group={group} assistants={assistants} onClose={() => setEditing(false)} />}
      <ConfirmDialog
        open={deleting}
        title={t('groups.delete.title', { name: group.name })}
        body={<p>{t('groups.delete.body')}</p>}
        confirmLabel={t('groups.delete.action')}
        busy={busy}
        onConfirm={() => void remove()}
        onClose={() => setDeleting(false)}
      />
    </>
  );
}

// A group's name, what it is for and its assistants, changed together.
function EditGroup({
  group,
  assistants,
  onClose,
}: {
  group: GroupView;
  assistants: AssistantView[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [name, setName] = useState(group.name);
  const [purpose, setPurpose] = useState(group.purpose);
  // Those that are still the space's assistants, in the group's order.
  const members = group.members.filter((id) => assistants.some((assistant) => assistant.id === id));
  const [chosen, setChosen] = useState(members);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = {
    ...(name.trim() !== group.name && { name: name.trim() }),
    ...(purpose.trim() !== group.purpose && { purpose: purpose.trim() }),
    ...(chosen.join() !== members.join() && { assistantIds: chosen }),
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api<GroupView>('PATCH', `/api/groups/${group.id}`, changed);
      await queryClient.invalidateQueries({ queryKey: ['groups', group.spaceId] });
      onClose();
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };

  return (
    <Dialog open title={t('groups.edit.title')} onClose={onClose} busy={busy}>
      <form className="stack" onSubmit={submit} noValidate>
        <Field label={t('groups.new.name')}>
          {(props) => (
            <input
              {...props}
              className="input"
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <PurposeField value={purpose} onChange={setPurpose} />
        <AssistantChoices list={assistants} chosen={chosen} onChange={setChosen} disabled={busy} />
        {error && <Notice tone="error">{error}</Notice>}
        <div className="row spread">
          <Button variant="quiet" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button
            type="submit"
            variant="primary"
            busy={busy}
            // A group that lost assistants can still get a new name or purpose.
            disabled={
              !name.trim() ||
              Object.keys(changed).length === 0 ||
              ('assistantIds' in changed && chosen.length < GROUP_MEMBERS_MIN)
            }
          >
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
