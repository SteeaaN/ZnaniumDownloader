function enablePopupZoom() {
    const baseWidth = document.body.offsetWidth;

    function resize() {
        const width = document.documentElement.clientWidth;
        document.body.style.zoom = width <= 480 ? width / baseWidth : 1;
    }

    resize();
    window.addEventListener('resize', resize);
}
