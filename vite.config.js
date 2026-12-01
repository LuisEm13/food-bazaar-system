import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ command }) => ({
    plugins: [react(), tailwindcss()],

    base: command === 'serve' || process.env.VERCEL
        ? '/'
        : '/food-bazaar-system/',
}));