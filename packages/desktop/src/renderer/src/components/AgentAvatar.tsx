import type { AgentKind, AgentProfileAvatar } from '@antumi/protocol'
import { useCore } from '../core-store'
import { agentAvatarUri } from './agent-mascots'
import { AgentIcon } from './icons'

// A face as given: the editor shows a reroll before it is saved. An <img>, so one face's SVG ids
// never meet another's in the page; its colours are the drawing's own, which the interface's
// tokens cannot reach inside an image.
export function MascotAvatar({ id, avatar }: { id: string; avatar: AgentProfileAvatar | undefined }) {
  return <img className="agent-avatar" src={agentAvatarUri(id, avatar)} alt="" draggable={false} />
}

// A saved agent's face, as its profile has it: the one the user rerolled, or else the one its id
// gives, so a rename keeps it.
export function AgentAvatar({ id }: { id: string }) {
  const avatar = useCore((s) => s.agentProfiles[id]?.avatar)
  return <MascotAvatar id={id} avatar={avatar} />
}

// The face of an agent the user saved; a direct call runs as a stand-in profile with a fresh id
// each time, which has no face of its own, so it keeps its agent's logo.
export function ProfileAvatar({ profile }: { profile: { id: string; agent: AgentKind } }) {
  const saved = useCore((s) => Boolean(s.agentProfiles[profile.id]))
  return saved ? <AgentAvatar id={profile.id} /> : <AgentIcon agent={profile.agent} />
}
