<script setup lang="ts">
import { computed, h, nextTick, onMounted, ref, watch } from 'vue'
import { NAlert, NButton, NConfigProvider, NDataTable, NDrawer, NDrawerContent, NForm, NFormItem, NInput, NInputNumber, NModal, NPagination, NPopconfirm, NSelect, NSpace, NTabPane, NTabs, NTag, type DataTableColumns } from 'naive-ui'
import { useRoute, useRouter } from 'vue-router'
import { adminApi, AdminError } from './api'

interface Item { id: string; name: string; position: number }
interface Stage extends Item { version: number; lessonCount: number; importedAt: string | null }
interface Grade extends Item { stages: Stage[] }
interface User { id: number; username: string; nickname: string; role: string; disabled: boolean; streak: number; completedLessons: number; createdAt: string; lastSeenAt: string }
const activityNames = { learning: '学习中', replay: '重练中', supplement: '补学中', completed: '已通关' }
interface LessonRecord {
  stageId: string; stageName: string; lessonId: string; lessonTitle: string; completedTitle: string | null
  status: keyof typeof activityNames; completed: boolean; independentCorrect: number; assistedCorrect: number
}
interface UserDetails {
  user: User
  lessons: LessonRecord[]
  checkins: string[]
  totalCheckins: number
}
type Edit = { kind: 'grade' | 'stage'; id?: string; name: string; position: number; stableId: string }
const route = useRoute()
const router = useRouter()
const userView = computed(() => route.name === 'admin-users')
const access = ref<'loading' | 'guest' | 'denied' | 'admin'>('loading')
const identity = ref('')
const login = ref({ username: '', password: '' })
const notice = ref('')
const error = ref('')
const modalError = ref('')
const drawerError = ref('')
const loading = ref(false)
const saving = ref(false)
const grades = ref<Grade[]>([])
const gradeId = ref<string | null>(null)
const grade = computed(() => grades.value.find(item => item.id === gradeId.value))
const edit = ref<Edit | null>(null)
const target = ref<Stage | null>(null)
const file = ref<File | null>(null)
const pending = ref<{ close: () => void } | null>(null)
const query = ref('')
const status = ref('all')
const applied = ref({ q: '', status: 'all' })
const userPage = ref(1)
const users = ref<User[]>([])
const usersTotal = ref(0)
const activeUser = ref<User | null>(null)
const detail = ref<UserDetails | null>(null)
const detailTab = ref('profile')
const dayPage = ref(1)
const detailLoading = ref(false)
const detailTabs = ['profile', 'progress', 'checkins']
const pageSize = 20
let detailRequest = 0
let listRequest = 0
let trigger: HTMLElement | null = null

const themeOverrides = {
  common: { primaryColor: '#08796d', primaryColorHover: '#096b62', primaryColorPressed: '#075b54', borderRadius: '8px' },
}
const messages: Record<string, string> = {
  invalid_credentials: '账号或密码有误。', forbidden: '此账号没有后台权限。',
  grade_exists: '年级名称或标识已存在。', stage_exists: '此阶段名称或标识已存在。',
  invalid_grade: '请检查年级名称、顺序和标识。', invalid_stage: '请检查阶段名称、顺序和标识。',
  invalid_position: '显示顺序超出范围。', unauthorized: '登录已过期，请重新登录。',
  account_disabled: '此账号已停用。', admin_state_protected: '管理员账号状态不可在此修改。',
}
function describe(problem: unknown) {
  if (problem instanceof AdminError) return problem.messageText || messages[problem.code] || '操作失败，请检查输入后再试。'
  return '连接失败，请稍后再试。'
}
function date(value: string | null) {
  return value ? new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : '—'
}
function rememberTrigger() { trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null }
function restoreFocus() {
  const previous = trigger
  trigger = null
  nextTick(() => previous?.focus({ preventScroll: true }))
}
function closeDetail() {
  detailRequest++
  activeUser.value = null
  detail.value = null
  detailLoading.value = false
  drawerError.value = ''
  restoreFocus()
}
function clearModal() {
  edit.value = null
  target.value = null
  file.value = null
  modalError.value = ''
  restoreFocus()
}
function requestClose() {
  if (saving.value) return
  if (file.value || (edit.value && JSON.stringify(edit.value) !== originalEdit)) {
    pending.value = { close: clearModal }
    return
  }
  clearModal()
}

async function loadCourses(preferred = gradeId.value) {
  const result = await adminApi<{ grades: Grade[] }>('/api/admin/courses')
  grades.value = result.grades
  gradeId.value = result.grades.find(item => item.id === preferred)?.id ?? result.grades[0]?.id ?? null
}
async function loadUsers() {
  const current = ++listRequest
  const params = new URLSearchParams({ q: applied.value.q, status: applied.value.status, page: String(userPage.value), pageSize: String(pageSize) })
  const result = await adminApi<{ users: User[]; total: number }>('/api/admin/users?' + params)
  if (current === listRequest) {
    users.value = result.users
    usersTotal.value = result.total
  }
}
async function refresh() {
  loading.value = true
  error.value = ''
  try {
    await (userView.value ? loadUsers() : loadCourses())
  } catch (problem) {
    if (problem instanceof AdminError && problem.status === 401) access.value = 'guest'
    error.value = describe(problem)
  } finally { loading.value = false }
}
async function readAccess() {
  try {
    const account = await adminApi<{ nickname: string; role: string }>('/api/me')
    identity.value = account.nickname
    access.value = account.role === 'admin' ? 'admin' : 'denied'
    if (access.value === 'admin') await refresh()
  } catch (problem) {
    access.value = 'guest'
    if (!(problem instanceof AdminError && problem.status === 401)) error.value = describe(problem)
  }
}
async function authenticate() {
  error.value = ''
  loading.value = true
  try {
    await adminApi('/api/auth/login', { method: 'POST', json: login.value })
    login.value.password = ''
    await readAccess()
  } catch (problem) { error.value = describe(problem) } finally { loading.value = false }
}
async function signOut() {
  try {
    await adminApi('/api/auth/logout', { method: 'POST' })
    access.value = 'guest'
    notice.value = ''
    error.value = ''
  } catch (problem) { error.value = describe(problem) }
}
async function navigate(name: string) {
  await router.push({ name })
}
watch(() => route.name, () => {
  notice.value = ''
  if (access.value === 'admin') void refresh()
})
let originalEdit = ''
function openEdit(kind: Edit['kind'], existing?: Item) {
  rememberTrigger()
  const count = kind === 'grade' ? grades.value.length : grade.value?.stages.length ?? 0
  edit.value = { kind, id: existing?.id, name: existing?.name ?? '', position: existing?.position ?? count + 1, stableId: existing?.id ?? '' }
  originalEdit = JSON.stringify(edit.value)
}
const editName = computed(() => edit.value?.kind === 'grade' ? '年级' : '阶段')
const maxPosition = computed(() => (edit.value?.kind === 'grade' ? grades.value.length : grade.value?.stages.length ?? 0) + (edit.value?.id ? 0 : 1))
async function saveEdit() {
  const form = edit.value
  if (!form) return
  saving.value = true
  modalError.value = ''
  const editing = Boolean(form.id)
  try {
    const url = form.kind === 'grade'
      ? '/api/admin/grades' + (editing ? '/' + form.id : '')
      : editing ? '/api/admin/stages/' + form.id : '/api/admin/grades/' + gradeId.value + '/stages'
    const saved = await adminApi<Item>(url, {
      method: editing ? 'PATCH' : 'POST',
      json: { name: form.name, position: form.position, ...(!editing && form.stableId.trim() ? { id: form.stableId.trim() } : {}) },
    })
    await loadCourses(form.kind === 'grade' ? saved.id : gradeId.value)
    notice.value = editName.value + '已保存'
    clearModal()
  } catch (problem) { modalError.value = describe(problem) } finally { saving.value = false }
}
function openImport(stage: Stage) {
  rememberTrigger()
  target.value = stage
}
async function importPackage() {
  if (!target.value || !file.value) return
  saving.value = true
  modalError.value = ''
  try {
    const result = await adminApi<{ status: string; version: number }>('/api/admin/stages/' + target.value.id + '/import', {
      method: 'POST', headers: { 'content-type': 'application/zip' }, body: file.value,
    })
    await loadCourses()
    notice.value = result.status === 'unchanged' ? '当前课程包已是此版本。' : '已导入课程包 v' + result.version
    clearModal()
  } catch (problem) { modalError.value = describe(problem) } finally { saving.value = false }
}
function filterUsers(reset = false) {
  if (reset) { query.value = ''; status.value = 'all' }
  applied.value = { q: query.value.trim(), status: status.value }
  userPage.value = 1
  refresh()
}
function changeUserPage(page: number) { userPage.value = page; refresh() }
async function loadDetail() {
  const user = activeUser.value
  if (!user) return
  const current = ++detailRequest
  detailLoading.value = true
  drawerError.value = ''
  try {
    const response = await adminApi<UserDetails>('/api/admin/users/' + user.id + '?page=' + dayPage.value + '&pageSize=' + pageSize)
    if (current === detailRequest) detail.value = response
  } catch (problem) {
    if (current === detailRequest) drawerError.value = describe(problem)
  } finally {
    if (current === detailRequest) detailLoading.value = false
  }
}
function openDetail(user: User) {
  rememberTrigger()
  activeUser.value = user
  detailTab.value = 'profile'
  dayPage.value = 1
}
watch(detailTab, tab => {
  if (tab !== 'profile' && !detail.value && !detailLoading.value) void loadDetail()
})
function detailTabProps(name: string) {
  return {
    id: 'admin-tab-' + name,
    role: 'tab',
    tabindex: detailTab.value === name ? 0 : -1,
    'aria-selected': detailTab.value === name,
    'aria-controls': 'admin-panel-' + name,
    onKeydown(event: KeyboardEvent) {
      const index = detailTabs.indexOf(name)
      const target = event.key === 'ArrowLeft' ? (index + detailTabs.length - 1) % detailTabs.length
        : event.key === 'ArrowRight' ? (index + 1) % detailTabs.length
          : event.key === 'Home' ? 0 : event.key === 'End' ? detailTabs.length - 1 : null
      if (target === null) return
      event.preventDefault()
      detailTab.value = detailTabs[target]
      nextTick(() => document.getElementById('admin-tab-' + detailTabs[target])?.focus())
    },
  }
}
async function toggleUser(user: User) {
  error.value = ''
  try {
    await adminApi('/api/admin/users/' + user.id, { method: 'PATCH', json: { disabled: !user.disabled } })
    await loadUsers()
    notice.value = user.nickname + (user.disabled ? ' 已启用。' : ' 已停用。')
  } catch (problem) { error.value = describe(problem) }
}
const stageColumns: DataTableColumns<Stage> = [
  { title: '学习阶段', key: 'name', minWidth: 145, render: row => h('div', [h('strong', row.name), h('small', { class: 'admin-secondary' }, row.id)]) },
  { title: '课程包', key: 'package', minWidth: 110, render: row => h(NTag, { size: 'small', type: row.version ? 'success' : 'default' }, () => row.version ? '已导入 v' + row.version : row.lessonCount ? '内置样课' : '待导入') },
  { title: '关卡数', key: 'count', width: 85, render: row => row.lessonCount + ' 关' },
  { title: '最近导入', key: 'date', minWidth: 150, render: row => date(row.importedAt) },
  { title: '操作', key: 'actions', width: 200, render: row => h(NSpace, { align: 'center' }, () => [
    h(NButton, { text: true, type: 'primary', 'aria-label': '编辑' + row.name, onClick: () => openEdit('stage', row) }, () => '编辑'),
    h(NButton, { size: 'small', 'aria-label': '导入课程包 ' + row.name, onClick: () => openImport(row) }, () => '导入课程包'),
  ]) },
]
const userColumns: DataTableColumns<User> = [
  { title: '昵称 / 账号', key: 'nickname', minWidth: 150, render: row => h('div', [
    h(NButton, { text: true, type: 'primary', onClick: () => openDetail(row) }, () => row.nickname),
    h('small', { class: 'admin-secondary' }, '@' + row.username),
  ]) },
  { title: '状态', key: 'status', width: 100, render: row => h(NTag, { size: 'small', type: row.disabled ? 'warning' : 'success' }, () => row.disabled ? '已停用' : '启用中') },
  { title: '已通关', key: 'progress', width: 105, render: row => row.completedLessons + ' 关' },
  { title: '连续打卡', key: 'streak', width: 105, render: row => row.streak + ' 天' },
  { title: '操作', key: 'actions', width: 130, render: row => row.role === 'admin' ? '管理员' : h(NPopconfirm, {
    positiveText: row.disabled ? '启用账号' : '停用账号', negativeText: '取消', onPositiveClick: () => toggleUser(row),
  }, {
    trigger: () => h(NButton, { size: 'small', 'aria-label': (row.disabled ? '启用 ' : '停用 ') + row.nickname }, () => row.disabled ? '启用' : '停用'),
    default: () => row.disabled ? '允许「' + row.nickname + '」重新登录？' : '停用「' + row.nickname + '」并结束该账号的会话？',
  }) },
]
onMounted(readAccess)
</script>

<template>
  <NConfigProvider :theme-overrides="themeOverrides">
    <div class="admin-shell">
      <header class="admin-topbar">
        <RouterLink class="admin-brand" to="/"><span class="admin-mark" aria-hidden="true">日</span><strong>日和</strong></RouterLink>
        <nav v-if="access === 'admin'" aria-label="后台导航">
          <NButton :secondary="!userView" :type="!userView ? 'primary' : 'default'" @click="navigate('admin-courses')">课程管理</NButton>
          <NButton :secondary="userView" :type="userView ? 'primary' : 'default'" @click="navigate('admin-users')">用户管理</NButton>
        </nav>
        <div v-if="access === 'admin' || access === 'denied'" class="admin-identity"><span>{{ identity }}</span><NButton text @click="signOut">退出登录</NButton></div>
      </header>

      <main v-if="access === 'admin'" class="admin-main">
        <section class="admin-banner">
          <h1>{{ userView ? '用户管理' : '课程管理' }}</h1>
          <svg v-if="!userView" aria-hidden="true" viewBox="0 0 320 112"><circle cx="225" cy="50" r="32" fill="#f5b39b"/><path fill="#dbe8e9" d="M0 112Q55 64 94 80L140 112M176 112Q254 55 320 95V112"/><path d="M40 112Q104 87 142 26L169 26Q209 86 282 112" fill="#97bfc1"/><path d="M118 59L142 26H169L195 59L169 48L164 61L147 46L134 57L133 48Z" fill="white"/><path d="M0 112Q48 84 113 100T229 94T320 91V112" fill="#639897"/><path d="M258 112V71M292 112V71M250 82H300M244 68Q275 74 306 68" fill="none" stroke="#245e60" stroke-width="5"/></svg>
        </section>

        <NAlert v-if="notice" type="success" closable @close="notice = ''">{{ notice }}</NAlert>
        <NAlert v-if="error" type="error" closable @close="error = ''">{{ error }}</NAlert>

        <section v-if="!userView" class="admin-card">
          <div class="admin-toolbar">
            <NSelect v-model:value="gradeId" class="admin-select" aria-label="选择年级" placeholder="选择年级" :options="grades.map(item => ({ value: item.id, label: item.name }))" />
            <NButton :disabled="!grade" @click="openEdit('grade', grade)">编辑年级</NButton>
            <NButton @click="openEdit('grade')">新建年级</NButton>
            <NButton class="admin-push" type="primary" :disabled="!grade" @click="openEdit('stage')">新建阶段</NButton>
          </div>
          <NDataTable :columns="stageColumns" :data="grade?.stages ?? []" :row-key="row => row.id" :scroll-x="690" :loading="loading"><template #empty>暂无课程阶段</template></NDataTable>
        </section>
        <section v-else class="admin-card">
          <form class="admin-toolbar" @submit.prevent="filterUsers()">
            <NInput v-model:value="query" class="admin-search" aria-label="账号或昵称" placeholder="按账号或昵称搜索" maxlength="64" clearable />
            <NSelect v-model:value="status" class="admin-filter" aria-label="账号状态" :options="[{ value: 'all', label: '全部状态' }, { value: 'active', label: '启用中' }, { value: 'disabled', label: '已停用' }]" />
            <NButton type="primary" attr-type="submit">查询</NButton><NButton @click="filterUsers(true)">重置</NButton>
          </form>
          <NDataTable :columns="userColumns" :data="users" :row-key="row => row.id" :scroll-x="650" :loading="loading"><template #empty>没有匹配的用户</template></NDataTable>
          <footer v-if="usersTotal" class="admin-pager"><span>共 {{ usersTotal }} 位用户</span><NPagination :page="userPage" :page-size="pageSize" :item-count="usersTotal" @update:page="changeUserPage" /></footer>
        </section>
      </main>
      <main v-else class="admin-gate">
        <p v-if="access === 'loading'" role="status">正在检查登录状态…</p>
        <section v-else-if="access === 'denied'">
          <h1>管理员登录</h1><NAlert type="warning">当前账号没有后台权限。</NAlert>
          <p><RouterLink to="/">返回学习端</RouterLink></p>
        </section>
        <section v-else>
          <h1>管理员登录</h1>
          <NAlert v-if="error" type="error">{{ error }}</NAlert>
          <NForm tag="form" @submit.prevent="authenticate">
            <NFormItem label="账号"><NInput v-model:value="login.username" :input-props="{ required: true, autocomplete: 'username', 'aria-label': '管理员账号' }" /></NFormItem>
            <NFormItem label="密码"><NInput v-model:value="login.password" type="password" :input-props="{ required: true, autocomplete: 'current-password', 'aria-label': '管理员密码' }" /></NFormItem>
            <NButton type="primary" attr-type="submit" :loading="loading">登录后台</NButton>
          </NForm>
        </section>
      </main>

      <NModal :show="!!edit" preset="card" class="admin-modal" :title="(edit?.id ? '编辑' : '新建') + editName" :aria-label="(edit?.id ? '编辑' : '新建') + editName" :mask-closable="false" @update:show="value => { if (!value) requestClose() }">
        <NForm v-if="edit" tag="form" @submit.prevent="saveEdit">
          <NAlert v-if="modalError" type="error">{{ modalError }}</NAlert>
          <NFormItem :label="editName + '名称'"><NInput v-model:value="edit.name" maxlength="32" :input-props="{ required: true, 'aria-label': editName + '名称' }" /></NFormItem>
          <NFormItem label="显示顺序"><NInputNumber :value="edit.position" :min="1" :max="maxPosition" :input-props="{ 'aria-label': '显示顺序' }" @update:value="value => { if (edit && value !== null) edit.position = value }" /></NFormItem>
          <NFormItem label="稳定标识"><NInput v-model:value="edit.stableId" :disabled="!!edit.id" placeholder="留空时自动生成" maxlength="64" :input-props="{ 'aria-label': '稳定标识' }" /></NFormItem>
          <div class="admin-modal-actions"><NButton :disabled="saving" @click="requestClose">取消</NButton><NButton attr-type="submit" type="primary" :loading="saving" :disabled="!edit.name.trim()">保存</NButton></div>
        </NForm>
      </NModal>
      <NModal :show="!!target" preset="card" class="admin-modal" title="导入课程包" aria-label="导入课程包" :mask-closable="false" @update:show="value => { if (!value) requestClose() }">
        <p v-if="target">目标阶段 <strong>{{ grade?.name }} / {{ target.name }}</strong></p>
        <p v-if="target" class="admin-secondary">包清单标识为 {{ gradeId }} / {{ target.id }}。导入成功后，新开课使用新版。</p>
        <NAlert v-if="modalError" type="error" class="admin-import-error">{{ modalError }}</NAlert>
        <NAlert v-if="saving" type="info">正在上传和校验课程包…</NAlert>
        <label class="admin-file">课程包文件（ZIP） <input type="file" accept=".zip,application/zip" :disabled="saving" @change="event => file = (event.target as HTMLInputElement).files?.[0] ?? null"></label>
        <template #footer><div class="admin-modal-actions"><NButton :disabled="saving" @click="requestClose">取消</NButton><NButton type="primary" :loading="saving" :disabled="!file" @click="importPackage">{{ target?.version ? '导入并覆盖' : '首次导入' }}</NButton></div></template>
      </NModal>
      <NModal :show="!!pending" preset="dialog" type="warning" title="放弃本次修改？" positive-text="放弃修改" negative-text="继续编辑" @positive-click="pending?.close(); pending = null" @update:show="value => { if (!value) pending = null }" />

      <NDrawer :show="!!activeUser" :width="560" class="admin-drawer" @update:show="value => { if (!value) closeDetail() }">
        <NDrawerContent :title="activeUser?.nickname || '用户资料'" closable>
          <NAlert v-if="drawerError" type="error">{{ drawerError }}</NAlert>
          <NTabs v-if="activeUser" v-model:value="detailTab" type="line">
            <NTabPane name="profile" tab="基本资料" :tab-props="detailTabProps('profile')" id="admin-panel-profile" role="tabpanel" aria-labelledby="admin-tab-profile"><dl class="admin-details"><dt>账号</dt><dd>@{{ activeUser.username }}</dd><dt>账号状态</dt><dd>{{ activeUser.disabled ? '已停用' : '启用中' }}</dd><dt>注册时间</dt><dd>{{ date(activeUser.createdAt) }}</dd><dt>最近活跃</dt><dd>{{ date(detail?.user.lastSeenAt ?? activeUser.lastSeenAt) }}</dd></dl></NTabPane>
            <NTabPane name="progress" tab="学习记录" :tab-props="detailTabProps('progress')" id="admin-panel-progress" role="tabpanel" aria-labelledby="admin-tab-progress">
              <p v-if="detailLoading" role="status">正在加载…</p>
              <p v-else-if="detail && !detail.lessons.length">暂无学习记录。</p>
              <ul v-else-if="detail" class="admin-records">
                <li v-for="item in detail.lessons" :key="item.stageId + '/' + item.lessonId">
                  <strong>{{ item.stageName }} · {{ item.lessonTitle }}</strong>
                  <span>{{ activityNames[item.status] }}<template v-if="item.completed && item.status !== 'completed'"> · 已通关</template></span>
                  <span v-if="item.completed" class="admin-secondary">
                    <template v-if="item.completedTitle && item.completedTitle !== item.lessonTitle">{{ item.completedTitle }} · </template>
                    独立答对 {{ item.independentCorrect }} 项<template v-if="item.assistedCorrect"> · 辅助答对 {{ item.assistedCorrect }} 项</template>
                  </span>
                </li>
              </ul>
            </NTabPane>
            <NTabPane name="checkins" tab="打卡历史" :tab-props="detailTabProps('checkins')" id="admin-panel-checkins" role="tabpanel" aria-labelledby="admin-tab-checkins">
              <p>连续打卡 {{ detail?.user.streak ?? activeUser.streak }} 天</p>
              <p v-if="detailLoading" role="status">正在加载…</p>
              <p v-else-if="detail && !detail.checkins.length">暂无打卡记录。</p>
              <ul v-else-if="detail" class="admin-records"><li v-for="day in detail.checkins" :key="day">{{ day }}</li></ul>
              <NPagination v-if="detail && detail.totalCheckins > pageSize" :page="dayPage" :page-size="pageSize" :item-count="detail.totalCheckins" @update:page="page => { dayPage = page; loadDetail() }" />
            </NTabPane>
          </NTabs>
          <template #footer><NButton @click="closeDetail">关闭</NButton></template>
        </NDrawerContent>
      </NDrawer>
    </div>
  </NConfigProvider>
</template>

<style>
.admin-records li { overflow-wrap: anywhere; }
.admin-shell{min-height:100vh;background:#f5f8f7;color:#213b40}.admin-topbar{min-height:66px;background:#fff;border-bottom:1px solid #dfe9e5;display:flex;align-items:center;gap:24px;padding:10px max(20px,calc((100vw - 1112px)/2))}.admin-topbar nav,.admin-identity{display:flex;align-items:center;gap:8px}.admin-identity{margin-left:auto}.admin-brand{display:flex;align-items:center;gap:10px;text-decoration:none;color:inherit;white-space:nowrap}.admin-mark{display:grid;place-items:center;width:34px;height:34px;border-radius:10px;background:#08796d;color:#fff;font-weight:700}.admin-main{max-width:1150px;margin:auto;padding:26px 20px}.admin-main>.n-alert{margin-bottom:12px}.admin-banner{position:relative;isolation:isolate;overflow:hidden;background:linear-gradient(100deg,#e1eeec,#f5efdf);border:1px solid #dfebe8;border-radius:14px;padding:23px;margin-bottom:20px}.admin-banner h1,.admin-gate h1{margin:0 0 8px;font-size:27px}.admin-banner svg{z-index:-1;position:absolute;left:auto;right:0;bottom:0;width:320px;opacity:.85}.admin-card{background:#fff;border:1px solid #e1ebe8;border-radius:12px;overflow:hidden}.admin-toolbar,.admin-pager{display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding:16px}.admin-select{width:165px}.admin-filter{width:115px}.admin-search{width:min(245px,100%)}.admin-push{margin-left:auto}.admin-pager{justify-content:flex-end}.admin-secondary{display:block;color:#51666a;font-size:13px;overflow-wrap:anywhere}.admin-modal{width:min(500px,calc(100vw - 28px))}.admin-modal .n-alert,.admin-gate .n-alert{margin-bottom:14px}.admin-modal-actions{display:flex;justify-content:flex-end;gap:8px}.admin-file{display:grid;gap:8px;margin:14px 0}.admin-file input{width:100%;background:#f7faf9;border:1px dashed #afc8c4;border-radius:8px;padding:12px}.admin-import-error{max-height:200px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere}.admin-drawer{max-width:100vw}.admin-details{display:grid;grid-template-columns:auto 1fr;gap:10px 20px}.admin-details dd{margin:0}.admin-records{padding:0;list-style:none}.admin-records li{display:grid;padding:12px 0;border-bottom:1px solid #e3ebe9}.admin-gate{width:min(440px,calc(100% - 28px));margin:40px auto}.admin-gate section{background:#fff;border:1px solid #e1ebe8;border-radius:14px;padding:22px}
@media(max-width:620px){.admin-topbar{gap:10px;flex-wrap:wrap;padding:8px 12px}.admin-topbar nav{order:2;width:100%}.admin-main{padding:14px 12px}.admin-banner{padding:16px}.admin-banner svg{opacity:.3}.admin-banner h1{font-size:23px}.admin-toolbar{padding:10px}.admin-push{margin-left:0}.admin-search{width:100%}.admin-select{width:100%}}
</style>
