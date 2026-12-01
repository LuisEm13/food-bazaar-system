import { env } from 'node:process';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ command }) => ({
    plugins: [react(), tailwindcss()],

    base: command === 'serve' || env.VERCEL
        ? '/'
        : '/food-bazaar-system/',
}));
