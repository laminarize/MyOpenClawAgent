// MyOpenClawAgent - Landing Page Interactions

(function() {
    'use strict';

    function init() {
        // Smooth scroll for anchor links
        document.querySelectorAll('a[href^="#"]').forEach(anchor => {
            anchor.addEventListener('click', function(e) {
                const href = this.getAttribute('href');
                if (!href || href === '#') return;
                const target = document.querySelector(href);
                if (target) {
                    e.preventDefault();
                    const headerOffset = 80;
                    const elementPosition = target.getBoundingClientRect().top;
                    const offsetPosition = elementPosition + window.pageYOffset - headerOffset;
                    window.scrollTo({ top: offsetPosition, behavior: 'smooth' });
                }
            });
        });
    }

    // Mobile menu toggle
    window.toggleMenu = function() {
        const nav = document.getElementById('main-nav');
        const btn = document.querySelector('.mobile-menu-btn');
        if (nav && btn) {
            nav.classList.toggle('active');
            btn.classList.toggle('active');
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
