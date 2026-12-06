import { div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { agents, closeOverlay, exec, keys, machines, openOverlay, panes, props, run, setShared, shared, spaces, terminals, window } from "herdr";
import { agentDescendants, agentParents, labelValue, nestSpace, representTab, setRepresent, spaceDescendants, spaceParents, writeAgentParent } from "./nest.js";
import { coreMachines, DEFAULT_COLOR, PALETTE, markFill, place } from "./spaces.js";

export function formatShortcut(keys, mac) {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase());

  return (keys ?? "").split(/\p{White_Space}+/u).filter(Boolean).map(stroke => {
    const parts = stroke.split("-");
    const held = new Set();
    let key;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const lower = lowerAscii(part);
      const mod = modifier.get(lower);
      if (mod) {
        held.add(mod);
      } else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held.add("shift");
        key = lower;
      } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
        key = "-";
        break;
      } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
        key = part;
        i++;
      } else {
        return stroke;
      }
    }
    // A modifier-only stroke presses the first held key in GPUI's priority order.
    if (key === undefined) {
      key = ["shift", "control", "alt", "platform", "function"].find(mod => held.has(mod));
      if (key === undefined) return stroke;
      held.delete(key);
    }
    const first = [...key][0] ?? "";
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
    return [...Object.keys(labels).filter(mod => held.has(mod)).map(mod => labels[mod]), label].join(mac ? "" : " ");
  }).join(", ");
}

export function icon(name, size) {
  return svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();
}

export class SidebarMenu {
  constructor(options, cx) {
    this.options = options;
    this.at = 0;
    this.colors = false;
    this.focus = cx.focus_handle();
    this.focus.focus();
    this.open = options.open ?? null; // the submenu shown (its label)
    if (options.menu === "agent" || options.menu === "tab" || options.menu === "pane") return;
    if (options.menu !== "space") {
      this.scroll = ScrollHandle.new();
      cx.spawn(async cx => {
        try { this.coreMachines = await coreMachines(); cx.notify(); } catch {}
      });
      return;
    }
    const space = spaces().find(s => s.id === options.space);
    const cwd = space && place(space, panes());
    if (!cwd) return;
    cx.spawn(async cx => {
      try {
        const on = space.machine;
        const [top, common] = await Promise.all([
          exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
          exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
        ]);
        if (top.code === 0 && common.code === 0) {
          this.git = common.stdout.replace(/\n$/, "") === `${top.stdout.replace(/\n$/, "")}/.git` ? "main" : "linked";
          cx.notify();
        }
      } catch {}
    });
  }

  machines() {
    const close = () => closeOverlay(props().overlay);
    const active = spaces().find(s => s.active)?.machine ?? null;
    const next = machinesFromSpaces();
    const names = new Set([...machines(), ...(this.coreMachines ?? [])].map(m => m.name).filter(Boolean));
    for (const remote of [...names].sort()) {
      if (!next.has(remote)) next.set(remote, null);
    }
    return [
      ...[...next].map(([name, space]) => ({
        label: name ?? "This computer", icon: name ? "server" : "monitor", checked: name === active,
        action: () => {
          close();
          if (space) run("space.select", { id: space.id });
          else run("space.new", { machine: name ?? "" });
        },
      })),
      { label: "Add machine", icon: "plus", action: () => { close(); run("mod.open", { name: "machine-add" }); } },
      { label: "Manage machines", icon: "settings", action: () => { close(); run("app.settings", { section: "machines" }); } },
    ];
  }

  spaceItems() {
    const { space: id } = this.options;
    const command = (label, icon, name) => ({ label, icon, hint: formatShortcut(keys().find(b => b.section === "global"
      && (b.action === name || b.action === `${name}:${id}`))?.keys, window()?.platform === "macos"), action: () => {
      closeOverlay(props().overlay);
      run(name, { id });
    } });
    const worktree = (label, action) => ({ label, icon: "git-branch", action: () => {
      closeOverlay(props().overlay);
      openOverlay({ mod: "worktree", kind: "dialog",
        ...(action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }),
        props: { space: id, action } });
    } });
    const close = () => closeOverlay(props().overlay);
    const sp = spaces();
    const space = sp.find(s => s.id === id);
    const parents = spaceParents(sp);
    const below = spaceDescendants(id, parents);
    const parent = parents.get(id) ?? null;
    // Nesting stays within a machine, as the sidebar groups spaces by machine.
    const candidates = sp.filter(s => s.id !== id && !below.has(s.id) && (s.machine ?? null) === (space?.machine ?? null));
    const rep = space ? representTab(space) : null;
    const tabName = tab => tab.named ? `${tab.index} · ${tab.name}` : `Tab ${tab.index}`;
    return [
      command("Rename", "square-pen", "space.rename"),
      ...(this.git ? [worktree("New worktree", "new"), worktree("Open worktree", "open")] : []),
      ...(this.git === "linked" ? [worktree("Remove worktree", "remove")] : []),
      { label: "Color", icon: "circle-check", action: () => { this.colors = !this.colors; this.colorAt = -1; } },
      { label: "Represent with", icon: "pin", separated: true, sub: () => [
        { label: "First tab (default)", checked: !rep, action: () => { setRepresent(id, null); close(); } },
        ...(space?.tabs ?? []).map(tab => ({ label: tabName(tab), checked: rep?.id === tab.id,
          action: () => { setRepresent(id, tab.id); close(); } })),
      ] },
      { label: "Nest under", icon: "folder", sub: () => candidates.length
        ? candidates.map(s => ({ label: s.name, checked: s.id === parent, action: () => { nestSpace(id, s.id); close(); } }))
        : [{ label: "No other space on this machine", disabled: true }] },
      ...(parent ? [{ label: "Unnest", icon: "chevron-left", action: () => { nestSpace(id, null); close(); } }] : []),
      { label: "Put on ice", icon: "archive", separated: true, action: () => { close();
        openOverlay({ mod: "ice", kind: "dialog", width: 640, height: 520, props: { freeze: { space: id } } }); } },
      command("Close", "x", "space.close"),
    ];
  }

  // A tab row's menu: show it, make it the one its space's row is drawn from, rename, settle.
  tabItems() {
    const { space: id, tab: tabId } = this.options;
    const close = () => closeOverlay(props().overlay);
    const space = spaces().find(s => s.id === id);
    const tab = space?.tabs?.find(x => x.id === tabId);
    if (!tab) return [{ label: "This tab is gone", icon: "x", action: close }];
    const rep = representTab(space);
    return [
      { label: "Show", icon: "terminal", action: () => { close(); if (!space.active) run("space.select", { id }); run("tab.select", { id: tabId }); } },
      rep?.id === tabId
        ? { label: "Stop representing the space", icon: "pin-off", action: () => { setRepresent(id, null); close(); } }
        : { label: "Represent the space", icon: "pin", action: () => { setRepresent(id, tabId); close(); } },
      { label: "Rename", icon: "square-pen", action: () => { close(); run("tab.rename", { id: tabId }); } },
      tab.settled
        ? { label: "Unsettle", icon: "archive", action: () => { close(); run("tab.unsettle", { id: tabId }); } }
        : { label: "Settle", icon: "archive", action: () => { close(); run("tab.settle", { id: tabId }); } },
    ];
  }

  // A pane row's menu (a pane of a split tab): focus it, zoom it, rename it, close it.
  paneItems() {
    const { space: id, tab: tabId, pane: paneId } = this.options;
    const close = () => closeOverlay(props().overlay);
    const pane = panes().find(p => p.pane === paneId);
    if (!pane) return [{ label: "This pane is gone", icon: "x", action: close }];
    const focus = () => {
      const space = spaces().find(s => s.id === id);
      if (space && !space.active) run("space.select", { id });
      if (!space?.tabs?.find(x => x.id === tabId)?.active) run("tab.select", { id: tabId });
      run("pane.focus", { pane: paneId });
    };
    return [
      { label: "Focus", icon: "terminal", action: () => { close(); focus(); } },
      { label: pane.zoomed ? "Unzoom" : "Zoom", icon: "layers", action: () => { close(); focus(); run("pane.zoom", { pane: paneId }); } },
      { label: "Rename", icon: "square-pen", action: () => { close(); run("pane.rename", { pane: paneId }); } },
      { label: "Close pane", icon: "x", separated: true, action: () => { close(); run("pane.close", { pane: paneId }); } },
    ];
  }

  // An agent row's menu: nest it under another agent, unnest it, pin it.
  agentItems() {
    const address = this.options.agent;
    const close = () => closeOverlay(props().overlay);
    const all = terminals();
    const list = agents();
    const agent = list.find(a => a.address === address);
    if (!agent) return [{ label: "This agent is gone", icon: "x", action: close }];
    const parents = agentParents(all);
    const parent = parents.get(address) ?? null;
    const below = agentDescendants(address, parents);
    const write = value => { close(); writeAgentParent(address, value); };
    const name = a => {
      const tab = a.tab_name && !/^\d+$/.test(a.tab_name) ? a.tab_name : a.title || a.program?.name;
      return [a.space_name, tab].filter(Boolean).join(" · ") || a.address;
    };
    const candidates = list.filter(a => a.address !== address && !below.has(a.address));
    return [
      { label: "Nest under", icon: "folder", sub: () => candidates.length
        ? candidates.map(a => ({ label: name(a), hint: a.address.includes("/") ? a.address.split("/")[0] : null, checked: a.address === parent,
          action: () => write(labelValue(address, all.find(k => k.address === a.address))) }))
        : [{ label: "No other agent", disabled: true }] },
      ...(parent ? [{ label: "Unnest", icon: "chevron-left", action: () => write("") }] : []),
      { label: agent.pinned ? "Unpin" : "Pin to the top", icon: agent.pinned ? "pin-off" : "pin", separated: true,
        action: () => { close(); run("terminal.pin", { terminal: address, pinned: !agent.pinned }); } },
      { label: "Fork…", icon: "git-branch", separated: true, action: () => { close();
        openOverlay({ mod: "ice", kind: "dialog", width: 560, height: 560, props: { fork: { agent: address } } }); } },
      { label: "Put on ice", icon: "archive", action: () => { close();
        openOverlay({ mod: "ice", kind: "dialog", width: 640, height: 520, props: { freeze: { agent: address } } }); } },
    ];
  }

  chooseColor(token) {
    const id = this.options.space;
    if (spaces().some(s => s.id === id)) setShared("space.colors", { ...(shared("space.colors") ?? {}), [id]: token });
    closeOverlay(props().overlay);
  }

  render(t) {
    const kind = this.options.menu;
    const menu = kind === "space" ? this.spaceItems() : kind === "tab" ? this.tabItems() : kind === "agent" ? this.agentItems() : kind === "pane" ? this.paneItems() : this.machines();
    const selected = shared("space.colors")?.[this.options.space] ?? DEFAULT_COLOR;
    return v_flex().id("sheet-side-menu").track_focus(this.focus).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .when(Boolean(this.scroll) && menu.length > 9, el => el.h(300).overflow_y_scrollbar().mode("hover").track_scroll(this.scroll))
      .when(!this.scroll, el => el.size_full().overflow_y_scrollbar().mode("hover"))
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          if (this.colors) { this.colors = false; this.colorAt = -1; }
          else closeOverlay(props().overlay);
        } else if (e.key === "up" || e.key === "down") {
          this.colorAt = -1;
          this.at = (this.at + (e.key === "down" ? 1 : menu.length - 1)) % menu.length;
          this.scroll?.scroll_to_item(this.at);
        } else if (this.colors && (e.key === "left" || e.key === "right")) {
          const count = PALETTE.length;
          this.colorAt = this.colorAt < 0 ? (e.key === "right" ? 0 : count - 1)
            : (this.colorAt + (e.key === "right" ? 1 : count - 1)) % count;
        } else if (e.key === "enter") {
          if (this.colors && this.colorAt >= 0) this.chooseColor(PALETTE[this.colorAt][0]);
          else if (menu[this.at]?.sub) this.open = this.open === menu[this.at].label ? null : menu[this.at].label;
          else menu[this.at]?.action();
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(menu.flatMap((item, i) => {
        const color = item.label === "Color";
        const row = h_flex().id(`menu-item-${i}`).h(31).px(8).gap(9).rounded(7).items_center().flex_none()
          .text_color(t.foreground).when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
          .on_click((_e, cx) => {
            this.at = i;
            if (item.sub) this.open = this.open === item.label ? null : item.label;
            else item.action();
            cx.notify();
          })
          .child(icon(item.icon, 14).text_color(t.muted))
          .child(div().flex_1().truncate().child(item.label))
          .when(Boolean(item.hint), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(item.hint)))
          .when(item.checked, el => el.child(icon("check", 14)))
          .when(color, el => el.child(icon(`chevron-${this.colors ? "down" : "right"}`, 11).text_color(t.dim)))
          .when(Boolean(item.sub), el => el.child(icon(`chevron-${this.open === item.label ? "down" : "right"}`, 11).text_color(t.dim)));
        const subRows = item.sub && this.open === item.label ? item.sub().map((s, j) =>
          h_flex().id(`menu-sub-${i}-${j}`).h(28).flex_none().pl(31).pr(8).gap(8).rounded(7).items_center()
            .text_color(s.disabled ? t.dim : t.foreground)
            .when(!s.disabled, el => el.cursor_pointer().hover(st => st.bg(t.hover)).on_click((_e, cx) => { s.action(); cx.notify(); }))
            .child(div().flex_1().min_w(0).truncate().child(s.label))
            .when(Boolean(s.hint), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(s.hint)))
            .when(Boolean(s.checked), el => el.child(icon("check", 13)))) : [];
        if (item.sub) return [...(item.separated ? [div().flex_none().mx(7).my(4).h(1).bg(t.border)] : []), row, ...subRows];
        if (item.separated) return [v_flex().flex_none().child(div().mx(7).my(4).h(1).bg(t.border)).child(row)];
        if (!color || !this.colors) return [row];
        return [row, h_flex().h(33).px(6).gap(3).items_center().children(PALETTE.map(([token, name], j) =>
          h_flex().id(`swatch-${token}`).size(28).items_center().justify_center().rounded(5)
            .tooltip(name).cursor_pointer().hover(s => s.bg(t.hover))
            .when(j === this.colorAt, el => el.bg(t.selected))
            .on_click(() => this.chooseColor(token))
            .child(h_flex().size(16).items_center().justify_center().rounded(4).bg(markFill(t, token))
              .when(token === selected, el => el.child(icon("check", 11).text_color(t.chrome))))))];
      }));
  }
}

function machinesFromSpaces() {
  const result = new Map([[null, null]]);
  for (const space of spaces()) {
    const name = space.machine ?? null;
    if (!result.get(name) || space.active) result.set(name, space);
  }
  return result;
}
