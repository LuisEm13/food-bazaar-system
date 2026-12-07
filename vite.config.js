import { cwd, env } from 'node:process';
import { defineConfig, loadEnv } from 'vite';
import { createPaymentStatusHandler } from './api/payment-status.mjs';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ command, mode }) => {
    const paymentStatus = (server) => {
        server.middlewares.use('/api/payment-status',createPaymentStatusHandler(loadEnv(mode,cwd(),'VITE_')));
    };
    return {
        plugins: [react(), tailwindcss(), { name:'payment-status-api', configureServer:paymentStatus, configurePreviewServer:paymentStatus }],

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
    };
});
