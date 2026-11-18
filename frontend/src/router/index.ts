import { createRouter, createWebHistory } from 'vue-router'
import RegistrationView from '../views/RegistrationView.vue'
import AdminView from '../views/AdminView.vue'
import LoginView from '../views/LoginView.vue'
import BoardView from '../views/BoardView.vue'
import AuctionLoginView from '../views/AuctionLoginView.vue'
import AuctionView from '../views/AuctionView.vue'
import HonorWallView from '../views/HonorWallView.vue'

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: '/',
      name: 'registration',
      component: RegistrationView
    },
    {
      path: '/admin',
      name: 'admin',
      component: AdminView,
      meta: { requiresAuth: true }
    },
    {
      path: '/login',
      name: 'login',
      component: LoginView
    },
    {
      path: '/board',
      name: 'board',
      component: BoardView
    },
    {
      path: '/auction-login',
      name: 'auction-login',
      component: AuctionLoginView
    },
    {
      path: '/honors',
      name: 'honors',
      component: HonorWallView
    },
    {
      path: '/auction',
      name: 'auction',
      component: AuctionView
    }
  ]
})

// 全局路由守卫
router.beforeEach((to, _from, next) => {
  if (to.meta.requiresAuth) {
    const token = localStorage.getItem('token');
    if (token) {
      next();
    } else {
      next('/login');
    }
  } else {
    next();
  }
});

export default router
