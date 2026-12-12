import { getRuntimeConfig } from '@/lib/runtime-config';
import { matchSecretPath, RouterProvider, usePathname } from '@/lib/router';
import { HomePage } from '@/pages/HomePage';
import { ViewSecretPage } from '@/pages/ViewSecretPage';
import { WeChatIntercept } from '@/pages/WeChatIntercept';

function isWeChatBrowser(): boolean {
    return typeof navigator !== 'undefined' && /MicroMessenger/i.test(navigator.userAgent);
}

function AppRoutes() {
    const pathname = usePathname();
    const { wechatIntercept } = getRuntimeConfig();

    if (pathname === '/wechat' || pathname === '/wechat/') {
        return <WeChatIntercept />;
    }

    if (pathname.startsWith('/s/')) {
        if (wechatIntercept || isWeChatBrowser()) {
            return <WeChatIntercept />;
        }
        const secretId = matchSecretPath(pathname);
        if (secretId) {
            return <ViewSecretPage key={secretId} id={secretId} />;
        }
    }

    return <HomePage />;
}

export function App() {
    return (
        <RouterProvider>
            <AppRoutes />
        </RouterProvider>
    );
}
