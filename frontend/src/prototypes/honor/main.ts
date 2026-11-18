import { createApp } from 'vue'
import HonorPrototype from './HonorPrototype.vue'
import './prototype.css'

createApp(HonorPrototype, {
  isAdmin: document.documentElement.dataset.honorPage === 'admin'
}).mount('#honor-prototype')
