import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { FriendDTO, MemberDTO, VoiceLibraryEntryDTO } from "@mera/shared";
import { api } from "../lib/api";
import { useMe } from "../lib/auth";
import { Button, Field, Modal } from "./ui";

export interface RelabelValue {
  speakerLabel: string;
  userId: string | null;
  /** a saved contact from the voiceprint library */
  contactId?: string | null;
  name: string | null;
  role: string | null;
}

/** Choose who a diarized speaker really is (meeting-scoped correction). */
export function SpeakerDialog({
  open,
  speakerLabel,
  currentName,
  currentRole,
  onClose,
  onSave,
}: {
  open: boolean;
  speakerLabel: string;
  currentName: string;
  currentRole: string | null;
  onClose: () => void;
  onSave: (v: RelabelValue) => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const me = useMe();
  const [people, setPeople] = useState<{ userId: string; name: string }[]>([]);
  const [contacts, setContacts] = useState<{ id: string; name: string }[]>([]);
  const [who, setWho] = useState<string>("__name");
  const [name, setName] = useState(currentName);
  const [role, setRole] = useState(currentRole ?? "");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(currentName);
    setRole(currentRole ?? "");
    setWho("__name");
    Promise.all([api.get<MemberDTO[]>("/api/workspace/members").catch(() => []), api.get<FriendDTO[]>("/api/friends").catch(() => [])]).then(([m, f]) => {
      const map = new Map<string, string>();
      m.forEach((x) => map.set(x.userId, x.name || x.username));
      f.filter((x) => x.status === "accepted").forEach((x) => map.set(x.userId, x.name || x.username));
      map.delete(me.user.id);
      setPeople([...map.entries()].map(([userId, n]) => ({ userId, name: n })));
    });
    api
      .get<VoiceLibraryEntryDTO[]>("/api/voice-library")
      .then((l) => setContacts(l.filter((e) => e.kind === "contact").map((e) => ({ id: e.id, name: e.name }))))
      .catch(() => setContacts([]));
  }, [open, currentName, currentRole, me.user.id]);

  async function save() {
    setBusy(true);
    try {
      await onSave({
        speakerLabel,
        userId: who === "__name" || who.startsWith("contact:") ? null : who,
        contactId: who.startsWith("contact:") ? who.slice(8) : null,
        name: who === "__name" ? name.trim() || null : null,
        role: role.trim() || null,
      });
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={t("speakers.relabelTitle")}>
      <div className="space-y-3">
        <p className="muted text-xs">{t("speakers.relabelHint")}</p>
        <Field label={t("speakers.who")}>
          <select className="input" value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="__name">{t("speakers.typeName")}</option>
            <option value={me.user.id}>{t("common.me")}</option>
            {people.map((p) => (
              <option key={p.userId} value={p.userId}>
                {p.name}
              </option>
            ))}
            {contacts.length > 0 && (
              <optgroup label={t("library.contacts")}>
                {contacts.map((c) => (
                  <option key={c.id} value={`contact:${c.id}`}>
                    {c.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </Field>
        {who === "__name" && (
          <Field label={t("speakers.name")}>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
        )}
        <Field label={t("speakers.role")}>
          <input className="input" value={role} placeholder={t("newMeeting.rolePlaceholder")} onChange={(e) => setRole(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" onClick={save} loading={busy}>
            {t("common.save")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
