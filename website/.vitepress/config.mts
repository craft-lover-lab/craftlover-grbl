import { defineConfig } from 'vitepress';

const REPO = 'https://github.com/craft-lover-lab/craftlover-grbl';
const KOFI = 'https://ko-fi.com/caftloverlab';
const FILES = 'https://craftlover.shop/shop/?category=laser&utm_source=clgrbl&utm_medium=referral&utm_campaign=nav_files';

export default defineConfig({
  title: 'CraftLover GRBL',
  description: 'Free, open-source laser software for GRBL diode lasers: design, frame and engrave from one window.',
  cleanUrls: true,
  lastUpdated: true,
  appearance: 'dark',
  head: [
    ['link', { rel: 'icon', type: 'image/png', href: '/icon.png' }],
    ['link', { rel: 'preconnect', href: 'https://fonts.googleapis.com' }],
    ['link', { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: '' }],
    ['link', { rel: 'stylesheet', href: 'https://fonts.googleapis.com/css2?family=Be+Vietnam+Pro:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500&display=swap' }],
    ['meta', { property: 'og:image', content: '/img/designer.webp' }],
  ],
  themeConfig: {
    logo: '/icon.png',
    socialLinks: [{ icon: 'github', link: REPO }],
    search: { provider: 'local' },
  },
  locales: {
    root: {
      label: 'English',
      lang: 'en',
      themeConfig: {
        nav: [
          { text: 'Guide', link: '/guide/' },
          { text: 'Machines', link: '/guide/machines' },
          { text: 'Download', link: `${REPO}/releases/latest/download/CraftLover-GRBL-Setup.exe` },
          { text: 'Laser files', link: FILES },
          { text: 'Support ☕', link: KOFI },
        ],
        sidebar: {
          '/guide/': [
            {
              text: 'Getting started',
              items: [
                { text: 'Install', link: '/guide/' },
                { text: 'Your first job', link: '/guide/first-job' },
                { text: 'Supported machines', link: '/guide/machines' },
                { text: 'Machine setup', link: '/guide/machine-setup' },
              ],
            },
            {
              text: 'Design',
              items: [
                { text: 'The workspace', link: '/guide/workspace' },
                { text: 'Importing files', link: '/guide/import' },
                { text: 'Text, QR codes and serial numbers', link: '/guide/text' },
                { text: 'Arranging and editing shapes', link: '/guide/arrange' },
              ],
            },
            {
              text: 'Laser',
              items: [
                { text: 'Layers and cut settings', link: '/guide/layers' },
                { text: 'Image engraving', link: '/guide/images' },
                { text: 'Running a job', link: '/guide/running' },
                { text: 'Materials and tests', link: '/guide/materials' },
                { text: 'Rotary and special tools', link: '/guide/rotary' },
              ],
            },
            {
              text: 'Reference',
              items: [
                { text: 'Keyboard shortcuts', link: '/guide/shortcuts' },
                { text: 'Troubleshooting', link: '/guide/troubleshooting' },
                { text: 'Safety', link: '/guide/safety' },
              ],
            },
          ],
        },
        editLink: { pattern: `${REPO}/edit/master/website/:path`, text: 'Improve this page' },
        footer: { message: 'Free and open source under the MIT license. · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · <a href="/code-signing">Code signing policy</a>', copyright: '© CraftLover Lab' },
      },
    },
    vi: {
      label: 'Tiếng Việt',
      lang: 'vi',
      link: '/vi/',
      themeConfig: {
        nav: [
          { text: 'Hướng dẫn', link: '/vi/guide/' },
          { text: 'Máy hỗ trợ', link: '/vi/guide/machines' },
          { text: 'Tải về', link: `${REPO}/releases/latest/download/CraftLover-GRBL-Setup.exe` },
          { text: 'File laser', link: FILES },
          { text: 'Ủng hộ ☕', link: KOFI },
        ],
        sidebar: {
          '/vi/guide/': [
            {
              text: 'Bắt đầu',
              items: [
                { text: 'Cài đặt', link: '/vi/guide/' },
                { text: 'Lần khắc đầu tiên', link: '/vi/guide/first-job' },
                { text: 'Máy được hỗ trợ', link: '/vi/guide/machines' },
                { text: 'Cài đặt máy', link: '/vi/guide/machine-setup' },
              ],
            },
            {
              text: 'Thiết kế',
              items: [
                { text: 'Màn hình làm việc', link: '/vi/guide/workspace' },
                { text: 'Nhập file', link: '/vi/guide/import' },
                { text: 'Chữ, mã QR và số serial', link: '/vi/guide/text' },
                { text: 'Sắp xếp và chỉnh hình', link: '/vi/guide/arrange' },
              ],
            },
            {
              text: 'Laser',
              items: [
                { text: 'Lớp và cài đặt cắt', link: '/vi/guide/layers' },
                { text: 'Khắc ảnh', link: '/vi/guide/images' },
                { text: 'Chạy job', link: '/vi/guide/running' },
                { text: 'Vật liệu và bài thử', link: '/vi/guide/materials' },
                { text: 'Rotary và công cụ đặc biệt', link: '/vi/guide/rotary' },
              ],
            },
            {
              text: 'Tra cứu',
              items: [
                { text: 'Phím tắt', link: '/vi/guide/shortcuts' },
                { text: 'Xử lý sự cố', link: '/vi/guide/troubleshooting' },
                { text: 'An toàn', link: '/vi/guide/safety' },
              ],
            },
          ],
        },
        editLink: { pattern: `${REPO}/edit/master/website/:path`, text: 'Sửa trang này' },
        footer: { message: 'Miễn phí và mã nguồn mở theo giấy phép MIT. · <a href="/vi/privacy">Quyền riêng tư</a> · <a href="/vi/terms">Điều khoản</a> · <a href="/vi/code-signing">Chính sách ký mã</a>', copyright: '© CraftLover Lab' },
        outline: { label: 'Trên trang này' },
        docFooter: { prev: 'Trang trước', next: 'Trang sau' },
        lastUpdated: { text: 'Cập nhật' },
        darkModeSwitchLabel: 'Giao diện',
        sidebarMenuLabel: 'Menu',
        returnToTopLabel: 'Lên đầu trang',
      },
    },
  },
});
