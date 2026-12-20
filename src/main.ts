import { createApp, h } from 'vue'
import { createRouter, createWebHistory, RouterView } from 'vue-router'
import LearnApp from './learn/App.vue'
import './styles.css'

const admin = () => import('./admin/AdminApp.vue')
const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'home', component: LearnApp },
    { path: '/chart', name: 'chart', component: LearnApp },
    { path: '/practice', name: 'practice', component: LearnApp },
    { path: '/profile', name: 'profile', component: LearnApp },
    { path: '/settings', name: 'settings', component: LearnApp },
    { path: '/settings/about', name: 'about', component: LearnApp },
    { path: '/settings/about/licenses', name: 'licenses', component: LearnApp },
    { path: '/admin', name: 'admin-courses', component: admin },
    { path: '/admin/users', name: 'admin-users', component: admin },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})

createApp({ render: () => h(RouterView) }).use(router).mount('#app')
