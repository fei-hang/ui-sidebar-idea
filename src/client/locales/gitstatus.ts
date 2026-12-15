/**
 * The Git-status button's words. The keys name where each string appears, and
 * the same eight locales the rest of the package ships are covered here.
 */
export const zh = {
  'button.label': 'Git 状态',
  'panel.loading': '正在读取 Git 状态…',
  'panel.clean': '工作区干净，没有未提交的更改。',
  'panel.noSession': '先打开一个会话，Git 状态会显示它的工作区。',
  'panel.notRepo': '这个工作区不是 Git 仓库。',
  'panel.error': '读取 Git 状态失败：{message}',
  'section.staged': '已暂存',
  'section.unstaged': '未暂存',
  'section.repos': '仓库',
  'action.refresh': '刷新',
  'action.commit': '提交',
  'action.commitPush': '提交并推送',
  'placeholder.message': '提交信息',
  'panel.committed': '已提交 {commit}。',
  'panel.committedPushed': '已提交 {commit} 并推送。',
  'panel.committedRepos': '已提交 {list}。',
  'panel.commitFailed': '提交失败：{message}',
  'panel.pushFailed': '已提交 {commit}，但推送失败：{message}',
  'badge.untracked': '未跟踪',
} satisfies Record<string, string>

/** Every key the panel and the rail button translate. */
export type SidebarGitStatusIdeaKey = keyof typeof zh

/** English copy. */
export const en = {
  'button.label': 'Git Status',
  'panel.loading': 'Reading Git status…',
  'panel.clean': 'The working tree is clean; nothing is uncommitted.',
  'panel.noSession': 'Open a Session and its Git status appears here.',
  'panel.notRepo': 'This workspace is not a Git repository.',
  'panel.error': 'Could not read Git status: {message}',
  'section.staged': 'Staged',
  'section.unstaged': 'Unstaged',
  'section.repos': 'Repositories',
  'action.refresh': 'Refresh',
  'action.commit': 'Commit',
  'action.commitPush': 'Commit and push',
  'placeholder.message': 'Commit message',
  'panel.committed': 'Committed {commit}.',
  'panel.committedPushed': 'Committed {commit} and pushed.',
  'panel.committedRepos': 'Committed {list}.',
  'panel.commitFailed': 'Commit failed: {message}',
  'panel.pushFailed': 'Committed {commit}, but the push failed: {message}',
  'badge.untracked': 'Untracked',
} satisfies Record<SidebarGitStatusIdeaKey, string>

/** Japanese copy. */
export const ja = {
  'button.label': 'Git ステータス',
  'panel.loading': 'Git ステータスを読み込んでいます…',
  'panel.clean': 'ワークツリーはクリーンです。未コミットの変更はありません。',
  'panel.noSession': 'セッションを開くと、その Git ステータスがここに表示されます。',
  'panel.notRepo': 'このワークスペースは Git リポジトリではありません。',
  'panel.error': 'Git ステータスを読み込めませんでした: {message}',
  'section.staged': 'ステージ済み',
  'section.unstaged': '未ステージ',
  'section.repos': 'リポジトリ',
  'action.refresh': '更新',
  'action.commit': 'コミット',
  'action.commitPush': 'コミットしてプッシュ',
  'placeholder.message': 'コミットメッセージ',
  'panel.committed': '{commit} をコミットしました。',
  'panel.committedPushed': '{commit} をコミットしてプッシュしました。',
  'panel.committedRepos': '{list} をコミットしました。',
  'panel.commitFailed': 'コミットできませんでした: {message}',
  'panel.pushFailed': '{commit} をコミットしましたが、プッシュできませんでした: {message}',
  'badge.untracked': '未追跡',
} satisfies Record<SidebarGitStatusIdeaKey, string>

/** Spanish copy. */
export const es = {
  'button.label': 'Estado de Git',
  'panel.loading': 'Leyendo el estado de Git…',
  'panel.clean': 'El árbol de trabajo está limpio; no hay cambios sin confirmar.',
  'panel.noSession': 'Abre una sesión y su estado de Git aparecerá aquí.',
  'panel.notRepo': 'Este espacio de trabajo no es un repositorio Git.',
  'panel.error': 'No se pudo leer el estado de Git: {message}',
  'section.staged': 'Preparado',
  'section.unstaged': 'Sin preparar',
  'section.repos': 'Repositorios',
  'action.refresh': 'Actualizar',
  'action.commit': 'Confirmar',
  'action.commitPush': 'Confirmar y enviar',
  'placeholder.message': 'Mensaje del commit',
  'panel.committed': 'Se confirmó {commit}.',
  'panel.committedPushed': 'Se confirmó {commit} y se envió.',
  'panel.committedRepos': 'Se confirmaron {list}.',
  'panel.commitFailed': 'No se pudo confirmar: {message}',
  'panel.pushFailed': 'Se confirmó {commit}, pero el envío falló: {message}',
  'badge.untracked': 'Sin seguimiento',
} satisfies Record<SidebarGitStatusIdeaKey, string>

/** French copy. */
export const fr = {
  'button.label': 'État Git',
  'panel.loading': 'Lecture de l’état Git…',
  'panel.clean': 'L’arbre de travail est propre ; rien n’est en attente de commit.',
  'panel.noSession': 'Ouvrez une session et son état Git apparaîtra ici.',
  'panel.notRepo': 'Cet espace de travail n’est pas un dépôt Git.',
  'panel.error': 'Lecture de l’état Git impossible : {message}',
  'section.staged': 'Indexé',
  'section.unstaged': 'Non indexé',
  'section.repos': 'Dépôts',
  'action.refresh': 'Actualiser',
  'action.commit': 'Valider',
  'action.commitPush': 'Valider et pousser',
  'placeholder.message': 'Message de commit',
  'panel.committed': '{commit} validé.',
  'panel.committedPushed': '{commit} validé et poussé.',
  'panel.committedRepos': '{list} validés.',
  'panel.commitFailed': 'Validation impossible : {message}',
  'panel.pushFailed': '{commit} validé, mais le push a échoué : {message}',
  'badge.untracked': 'Non suivi',
} satisfies Record<SidebarGitStatusIdeaKey, string>

/** German copy. */
export const de = {
  'button.label': 'Git-Status',
  'panel.loading': 'Git-Status wird gelesen…',
  'panel.clean': 'Der Arbeitsbaum ist sauber; es gibt keine offenen Änderungen.',
  'panel.noSession': 'Öffne eine Sitzung, dann erscheint hier ihr Git-Status.',
  'panel.notRepo': 'Dieser Arbeitsbereich ist kein Git-Repository.',
  'panel.error': 'Git-Status konnte nicht gelesen werden: {message}',
  'section.staged': 'Vorgemerkt',
  'section.unstaged': 'Nicht vorgemerkt',
  'section.repos': 'Repositorys',
  'action.refresh': 'Aktualisieren',
  'action.commit': 'Committen',
  'action.commitPush': 'Committen und pushen',
  'placeholder.message': 'Commit-Nachricht',
  'panel.committed': '{commit} committet.',
  'panel.committedPushed': '{commit} committet und gepusht.',
  'panel.committedRepos': '{list} committet.',
  'panel.commitFailed': 'Commit fehlgeschlagen: {message}',
  'panel.pushFailed': '{commit} committet, aber der Push ist fehlgeschlagen: {message}',
  'badge.untracked': 'Nicht verfolgt',
} satisfies Record<SidebarGitStatusIdeaKey, string>

/** Russian copy. */
export const ru = {
  'button.label': 'Статус Git',
  'panel.loading': 'Чтение статуса Git…',
  'panel.clean': 'Рабочее дерево чистое; незакоммиченных изменений нет.',
  'panel.noSession': 'Откройте сеанс, и здесь появится его статус Git.',
  'panel.notRepo': 'Эта рабочая область не является репозиторием Git.',
  'panel.error': 'Не удалось прочитать статус Git: {message}',
  'section.staged': 'В индексе',
  'section.unstaged': 'Вне индекса',
  'section.repos': 'Репозитории',
  'action.refresh': 'Обновить',
  'action.commit': 'Закоммитить',
  'action.commitPush': 'Закоммитить и отправить',
  'placeholder.message': 'Сообщение коммита',
  'panel.committed': 'Создан коммит {commit}.',
  'panel.committedPushed': 'Создан коммит {commit} и отправлен.',
  'panel.committedRepos': 'Созданы коммиты: {list}.',
  'panel.commitFailed': 'Не удалось создать коммит: {message}',
  'panel.pushFailed': 'Коммит {commit} создан, но отправка не удалась: {message}',
  'badge.untracked': 'Не отслеживается',
} satisfies Record<SidebarGitStatusIdeaKey, string>

/** Portuguese copy. */
export const pt = {
  'button.label': 'Status do Git',
  'panel.loading': 'Lendo o status do Git…',
  'panel.clean': 'A árvore de trabalho está limpa; não há alterações sem commit.',
  'panel.noSession': 'Abra uma sessão e o status do Git dela aparecerá aqui.',
  'panel.notRepo': 'Este espaço de trabalho não é um repositório Git.',
  'panel.error': 'Não foi possível ler o status do Git: {message}',
  'section.staged': 'Preparado',
  'section.unstaged': 'Não preparado',
  'section.repos': 'Repositórios',
  'action.refresh': 'Atualizar',
  'action.commit': 'Confirmar',
  'action.commitPush': 'Confirmar e enviar',
  'placeholder.message': 'Mensagem do commit',
  'panel.committed': '{commit} confirmado.',
  'panel.committedPushed': '{commit} confirmado e enviado.',
  'panel.committedRepos': '{list} confirmados.',
  'panel.commitFailed': 'Não foi possível confirmar: {message}',
  'panel.pushFailed': '{commit} confirmado, mas o envio falhou: {message}',
  'badge.untracked': 'Não rastreado',
} satisfies Record<SidebarGitStatusIdeaKey, string>
