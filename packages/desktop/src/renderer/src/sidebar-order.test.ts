import { describe, expect, it } from 'vitest'
import { Conversation, type LineageNode } from '@antumi/protocol'
import { conversationItem, type ItemGroup, type ListItem } from './conversation-list-items'
import { applySidebarOrder, moveSidebarItem, orderSidebarGroups, removeSidebarItem, sidebarChildScope, sidebarKeyboardMove } from './sidebar-order'
import { DEFAULT_PREFERENCES } from './preferences'

const ids = (id: string) => id
const defaults = DEFAULT_PREFERENCES.conversationSidebarOrder
const node = (n: number, children: LineageNode<ListItem>[] = []): LineageNode<ListItem> => ({
  item: conversationItem(Conversation.parse({
    id: `0000000${n}-0000-4000-8000-000000000000`, title: String(n), titleLocked: false,
    agent: 'claude', workspacePath: '/w', projectPaths: [], managedWorkspace: false,
    sessionId: null, createdAt: n, updatedAt: n,
  })),
  origin: null,
  children,
})

describe('sidebar manual order', () => {
  it('puts new rows before saved rows and new projects after saved projects', () => {
    const saved = ['second', 'missing', 'first']
    const items = ['new', 'first', 'second', 'more']
    expect(applySidebarOrder(items, saved, ids, 'first')).toEqual(['new', 'more', 'second', 'first'])
    expect(applySidebarOrder(items, saved, ids, 'last')).toEqual(['second', 'first', 'new', 'more'])
  })

  it('keeps untouched new rows at the top after a move', () => {
    const saved = ['a', 'hidden', 'b', 'c']
    const visible = ['n', 'm', 'a', 'b', 'c']
    expect(moveSidebarItem(saved, visible, 'c', 'b', 'before', 'first')).toEqual(['n', 'm', 'a', 'hidden', 'c', 'b'])
    expect(moveSidebarItem(saved, visible, 'n', 'b', 'after', 'first')).toEqual(['m', 'a', 'hidden', 'b', 'n', 'c'])
    expect(moveSidebarItem(saved, visible, 'b', 'n', 'before', 'first')).toEqual(['b', 'n', 'm', 'a', 'hidden', 'c'])
  })

  it('keeps hidden entries and the placement of new projects when moving a project', () => {
    expect(moveSidebarItem(['a', 'hidden', 'b', 'c'], ['a', 'b', 'c', 'new'], 'c', 'b', 'before', 'last'))
      .toEqual(['a', 'hidden', 'c', 'b', 'new'])
  })

  it('ignores drops on the dragged row or outside the active order', () => {
    expect(moveSidebarItem(['a'], ['a'], 'a', 'a', 'after', 'first')).toBeUndefined()
    expect(moveSidebarItem(['a', 'elsewhere'], ['a'], 'a', 'elsewhere', 'before', 'first')).toBeUndefined()
  })

  it('steps one position across a gap in the rendered rows and reveals both positions', () => {
    const order = ['first', 'hidden1', 'hidden2', 'selected']
    expect(sidebarKeyboardMove(order, 'first', 1)).toEqual({ target: 'hidden1', edge: 'after', revealThrough: 1 })
    expect(sidebarKeyboardMove(order, 'selected', -1)).toEqual({ target: 'hidden2', edge: 'before', revealThrough: 3 })
    expect(sidebarKeyboardMove(order, 'first', -1)).toBeUndefined()
    expect(sidebarKeyboardMove(order, 'selected', 1)).toBeUndefined()
    expect(sidebarKeyboardMove(order, 'filtered out', 1)).toBeUndefined()
  })

  it('keeps pinned and projectless groups fixed, and orders families without mutating them', () => {
    const fresh = node(3)
    const saved = node(2)
    const root = node(1, [saved, fresh])
    const other = node(4)
    Object.freeze(root)
    const group = (key: string, rank: number, families: LineageNode<ListItem>[] = [], project?: string): ItemGroup => ({
      key, rank, families, project, items: [], label: key,
    })
    const project = 'C:\\code\\app'
    const key = `project:${project}`
    const projectGroup = Object.freeze(group(key, 0, [root, other], project))
    const groups = [
      group('pinned', -1), projectGroup, group('project:/new', 0, [], '/new'),
      group('project:/first', 0, [], '/first'), group('projectless', 1),
    ]
    const { groups: sorted, scopes } = orderSidebarGroups(groups, {
      ...defaults, projects: ['project:/first', key],
      rows: { [key]: [root.item.id] }, children: { [root.item.id]: [saved.item.id] },
    })
    expect(sorted.map((item) => item.key)).toEqual(['pinned', 'project:/first', key, 'project:/new', 'projectless'])
    expect(scopes.get(key)).toEqual([other.item.id, root.item.id])
    expect(scopes.get(sidebarChildScope(root.item.id))).toEqual([fresh.item.id, saved.item.id])
    expect(projectGroup.families).toEqual([root, other])
    expect(root.children).toEqual([saved, fresh])
  })

  it('forgets confirmed deletions but preserves rows and scopes that are just hidden', () => {
    const key = 'project:C:\\code\\app'
    const order = {
      projects: [key],
      rows: { [key]: ['archived', 'deleted'] },
      children: { deleted: ['survivor'], other: ['deleted', 'pinned'], emptyAfterDelete: ['deleted'] },
    }
    expect(removeSidebarItem(order, 'absent')).toBe(order)
    expect(removeSidebarItem(order, 'deleted')).toEqual({
      projects: [key], rows: { [key]: ['archived'] }, children: { other: ['pinned'] },
    })
  })
})
