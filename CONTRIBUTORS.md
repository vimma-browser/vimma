# Contributors

Vimma is shaped by the people who use it. This page thanks those whose bug reports, feature
proposals and diagnoses changed how Vimma works.

A person is added here once five of the issues they opened have been implemented: closed as
completed by a merged change. Bug reports and feature proposals both count; duplicates and issues
closed as won't fix or invalid do not. The pull request that implements the fifth issue adds their
entry, listing their issues, and carries a `Co-authored-by:` trailer with their GitHub noreply
address, so GitHub also shows them as a contributor. Below five, each implemented issue is thanked
on the issue itself. The threshold rewards sustained help rather than a single report, and keeps
this list from inviting reports made only to be listed. Entries added before this rule stay as
they are. Each issue or pull request is written as a full link, such as
[#1612](https://github.com/vimma-browser/vimma/issues/1612), because GitHub does not link a bare
`#N` in a file it renders from the repository. See [CONTRIBUTING.md](CONTRIBUTING.md) for how to
take part.

## Thanks

- [@quintrino](https://github.com/quintrino) reported problems and proposed features across much of
  the keyboard layer:
  - Panes: a second split ([#1215](https://github.com/vimma-browser/vimma/issues/1215)), closing a
    pane keeping focus on that pane ([#1426](https://github.com/vimma-browser/vimma/issues/1426)),
    closing the last tab or pane closing Vimma
    ([#1428](https://github.com/vimma-browser/vimma/issues/1428)), and moving between panes in the
    order they appear on screen ([#2184](https://github.com/vimma-browser/vimma/issues/2184)).
  - Tabs: a new tab pushing an existing tab out of its pane
    ([#1059](https://github.com/vimma-browser/vimma/issues/1059)), closing the active tab from
    insert mode and the side panel ([#1223](https://github.com/vimma-browser/vimma/issues/1223)), a
    new tab from the side panel entering insert mode
    ([#1481](https://github.com/vimma-browser/vimma/issues/1481)), a click into the page closing
    the side panel ([#2459](https://github.com/vimma-browser/vimma/issues/2459)), moving a tab to a
    set position ([#2356](https://github.com/vimma-browser/vimma/issues/2356)), and loading
    sleeping tabs ([#2357](https://github.com/vimma-browser/vimma/issues/2357)).
  - Tab search: closing the selected tab without switching to it
    ([#2332](https://github.com/vimma-browser/vimma/issues/2332)), and a setting to list open tabs
    before closed ones ([#2333](https://github.com/vimma-browser/vimma/issues/2333)).
  - Bookmarks and bookmarklets: a command to open bookmarks
    ([#1219](https://github.com/vimma-browser/vimma/issues/1219)), bookmark names with spaces
    ([#1425](https://github.com/vimma-browser/vimma/issues/1425)), running bookmarklets from the
    command line ([#1220](https://github.com/vimma-browser/vimma/issues/1220)), and switching to a
    bookmark's tab when it is already open
    ([#2272](https://github.com/vimma-browser/vimma/issues/2272)).
  - Per-site settings and navigation: per-site unbinds
    ([#1224](https://github.com/vimma-browser/vimma/issues/1224)), a scroll speed setting
    ([#1074](https://github.com/vimma-browser/vimma/issues/1074)), and keyboard navigation
    ([#1473](https://github.com/vimma-browser/vimma/issues/1473)).
  - Command line: moving through it with the down arrow
    ([#1222](https://github.com/vimma-browser/vimma/issues/1222)), the arrows wrapping at both ends
    of the completion list ([#2355](https://github.com/vimma-browser/vimma/issues/2355)), chaining
    several commands under one name ([#2360](https://github.com/vimma-browser/vimma/issues/2360)),
    and the `:whatsnew` command missing after an update
    ([#2364](https://github.com/vimma-browser/vimma/issues/2364)).
  - Workspaces and packaging: containers interfering with an extension's sign-in
    ([#1221](https://github.com/vimma-browser/vimma/issues/1221)), broken automated Homebrew
    updates ([#1063](https://github.com/vimma-browser/vimma/issues/1063)), and `vimma` failing
    from a terminal on a Homebrew install
    ([#2461](https://github.com/vimma-browser/vimma/issues/2461)).
  - Documentation: issue numbers on this page that did not link to their issues
    ([#2458](https://github.com/vimma-browser/vimma/issues/2458)).
- [@nkh](https://github.com/nkh) proposed features and reported problems in the keys, workspaces and
  theming:
  - Keys: `v` and `V` in normal mode starting a selection, as in Vim
    ([#2748](https://github.com/vimma-browser/vimma/issues/2748)), and a command to close the whole
    window, which `:close_window` already provides
    ([#2616](https://github.com/vimma-browser/vimma/issues/2616)).
  - Workspaces: `:wsnew` without a name making `ws-1`, `ws-2` and so on
    ([#2674](https://github.com/vimma-browser/vimma/issues/2674)).
  - Theme: a setting for the colour of the start-page logo's lettering, and config file comments
    that spell colour as its keys do ([#2675](https://github.com/vimma-browser/vimma/issues/2675)),
    and local folder listings following the system's dark or light scheme
    ([#2676](https://github.com/vimma-browser/vimma/issues/2676)).
- [@conradbeach](https://github.com/conradbeach) diagnosed why a site unbind had no effect on digit
  keys, which still started a count, and tested the fix
  ([#1612](https://github.com/vimma-browser/vimma/issues/1612)).
- [@unazikx](https://github.com/unazikx) proposed features in the keys, the tab line, the theme and
  the address bar:
  - Keys: a setting that switches off every default key
    ([#2635](https://github.com/vimma-browser/vimma/issues/2635)), and an action that closes a tab
    without keeping it among the recently closed tabs
    ([#2842](https://github.com/vimma-browser/vimma/issues/2842)).
  - Tab line: tab names that share the line's width
    ([#2844](https://github.com/vimma-browser/vimma/issues/2844)).
  - Theme: colours for the link-hint labels
    ([#2846](https://github.com/vimma-browser/vimma/issues/2846)).
  - Address bar: opening it in the centre of the window or at its bottom
    ([#2843](https://github.com/vimma-browser/vimma/issues/2843)).
