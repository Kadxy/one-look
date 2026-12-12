import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';
import { resolveMaxUploadSizeMb } from './src/lib/constants.ts';

function devRuntimeConfigPlugin(): Plugin {
    return {
        name: 'one-look-dev-runtime-config',
        apply: 'serve',
        transformIndexHtml(html) {
            const maxUploadSizeMb = resolveMaxUploadSizeMb(
                process.env.MAX_UPLOAD_SIZE_MB ?? process.env.NEXT_PUBLIC_MAX_UPLOAD_SIZE_MB,
            );
            const script = `<script id="one-look-config" type="application/json">${
                JSON.stringify({ maxUploadSizeMb, wechatIntercept: false })
            }</script>`;
            return html.replace('<!--ONE_LOOK_CONFIG-->', () => script);
        },
    };
}

export default defineConfig({
    plugins: [react(), tailwindcss(), devRuntimeConfigPlugin()],
    resolve: {
        alias: {
            '@': fileURLToPath(new URL('./src', import.meta.url)),
        },
    },
    build: {
        outDir: 'dist',
        emptyOutDir: true,
        target: 'es2022',
    },
    server: {
        port: 3000,
        proxy: {
            '/api/': {
                target: 'http://127.0.0.1:3002',
                changeOrigin: false,
            },
        },
    },
});
