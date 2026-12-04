import { env } from 'node:process';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ command }) => ({
    plugins: [react(), tailwindcss()],

    base: command === 'serve' || env.VERCEL
        ? '/'
        : '/food-bazaar-system/',
    build: {
        rolldownOptions: {
            output: {
                codeSplitting: {
                    groups: [
                        { name: 'react', test: /[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/ },
                        { name: 'supabase', test: /[\\/]node_modules[\\/]@supabase[\\/]/ },
                    ],
                },
            },
        },
    },
}));
