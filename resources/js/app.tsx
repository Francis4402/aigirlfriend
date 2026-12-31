import { createInertiaApp } from '@inertiajs/react';

void createInertiaApp({
    title: (title) => title || 'Yuna',
    progress: {
        color: '#4B5563',
    },
});
