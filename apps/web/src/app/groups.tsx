import {
  type AssistantView,
  GROUP_MEMBERS_MAX,
  GROUP_MEMBERS_MIN,
  type GroupView,
  type SpaceView,
} from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { Pencil, Trash2 } from 'lucide-react';
import { type FormEvent, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router';
import { api, errorText } from '../api';
import { ChatView, type GroupChat } from '../chat/chat-view';
import { useChat } from '../chat/use-chat';
import { AssistantMark } from '../components/kite';
import { Loading } from '../components/loading';
import { ConfirmDialog, Dialog, RowMenu } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';
import { useAssistants, useGroups } from './data';
import type { ShellContext } from './shell';
import { FirstSpace } from './shell';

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

// A new group: its name and 2 to 5 of the space's assistants.
export function NewGroupPage() {
  const { t } = useTranslation();
  const { space } = useOutletContext<ShellContext>();
  const assistants = useAssistants(space?.id);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  // In the order chosen: the first answers a new group's first message that names no one.
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!space) return <FirstSpace />;
  if (assistants.isPending) return <Loading label={t('sidebar.loadingAssistants')} page />;
  const list = assistants.data ?? [];

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const group = await api<GroupView>('POST', `/api/spaces/${space.id}/groups`, {
        name: name.trim(),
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
      <h1>{t('groups.new.title')}</h1>
      <p className="supporting">{t('groups.new.intro')}</p>
      {list.length < GROUP_MEMBERS_MIN ? (
        <Notice>
          <p>{t('groups.new.tooFew')}</p>
          <Link to={`/s/${space.id}/new-assistant`}>{t('groups.new.newAssistant')}</Link>
        </Notice>
      ) : (
        <form className="stack" onSubmit={submit} noValidate>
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
          <fieldset className="choice-cards" disabled={busy}>
            <legend className="label">{t('groups.new.assistants')}</legend>
            <p className="supporting">
              {t('groups.new.assistantsHint', { min: GROUP_MEMBERS_MIN, max: GROUP_MEMBERS_MAX })}
            </p>
            {list.map((assistant) => {
              const on = chosen.includes(assistant.id);
              return (
                <label key={assistant.id} className="choice-card">
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={!on && chosen.length >= GROUP_MEMBERS_MAX}
                    onChange={() =>
                      setChosen((ids) => (on ? ids.filter((id) => id !== assistant.id) : [...ids, assistant.id]))
                    }
                  />
                  <AssistantMark assistant={{ ...assistant, newest: null }} size="small" />
                  <span className="choice-card-text">
                    <bdi className="choice-card-title">{assistant.name}</bdi>
                    {assistant.about.trim() && (
                      <span className="supporting" dir="auto">
                        {assistant.about.trim().split('\n')[0]}
                      </span>
                    )}
                  </span>
                </label>
              );
            })}
          </fieldset>
          {error && <Notice tone="error">{error}</Notice>}
          <div className="row">
            <Button
              type="submit"
              variant="primary"
              busy={busy}
              disabled={!name.trim() || chosen.length < GROUP_MEMBERS_MIN}
            >
              {t('groups.new.create')}
            </Button>
            <Button variant="quiet" onClick={() => navigate(-1)}>
              {t('common.cancel')}
            </Button>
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
  if (!group) return <Notice tone="error">{groups.error?.message ?? t('groups.gone')}</Notice>;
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
  const { drawerButton } = useOutletContext<ShellContext>();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const chat = useChat(group.id, space.id, true);
  // Its members as the space lists them now, in the group's order; one that was deleted is not among them.
  const shown: GroupChat = useMemo(
    () => ({
      id: group.id,
      name: group.name,
      spaceId: group.spaceId,
      members: group.members.flatMap((id) => assistants.find((assistant) => assistant.id === id) ?? []),
      read: group.read,
    }),
    [group, assistants],
  );
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const names = shown.members.map((member) => member.name).join(t('sidebar.listSeparator'));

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
            <bdi className="nav-name">{names}</bdi>
          </div>
        </div>
        <bdi className="supporting">{names}</bdi>
        <span className="grow" />
        <RowMenu
          label={t('pages.optionsFor', { name: group.name })}
          items={[
            {
              label: t('groups.rename.action'),
              icon: <Pencil size={18} aria-hidden="true" />,
              onSelect: () => setRenaming(true),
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
      <ChatView group={shown} marks={undefined} chat={chat} />
      <RenameGroup group={group} open={renaming} onClose={() => setRenaming(false)} />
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

function RenameGroup({ group, open, onClose }: { group: GroupView; open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [name, setName] = useState(group.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setName(group.name);
    setError(null);
    onClose();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api<GroupView>('PATCH', `/api/groups/${group.id}`, { name: name.trim() });
      await queryClient.invalidateQueries({ queryKey: ['groups', group.spaceId] });
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} title={t('groups.rename.title')} onClose={close} busy={busy}>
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
        {error && <Notice tone="error">{error}</Notice>}
        <div className="row spread">
          <Button variant="quiet" onClick={close} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!name.trim() || name.trim() === group.name}>
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
