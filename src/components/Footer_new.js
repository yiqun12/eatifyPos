import { useLanguage } from '../Language';
import React from 'react';

const Footer = () => {
  const { t } = useLanguage();
  return (
    <footer className="bg-blue-900 text-white">
      <div className="max-w-7xl mx-auto py-12 px-4 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-8">
          <div>
            <h3 className="text-lg font-semibold mb-4">7dollar POS</h3>
            <p className="text-gray-400">
              {t("Modern restaurant POS system solutions to help you improve efficiency and increase revenue.")}
            </p>
          </div>
          <div>
            <h3 className="text-lg font-semibold mb-4">{t("Product")}</h3>
            <ul className="space-y-2">
              <li><a href="#features" className="text-gray-400 hover:text-white transition-colors duration-300">{t("Features")}</a></li>
              <li><a href="#pricing" className="text-gray-400 hover:text-white transition-colors duration-300">{t("Pricing")}</a></li>
              <li><a href="#demo" className="text-gray-400 hover:text-white transition-colors duration-300">{t("Demo")}</a></li>
              <li><a href="#faq" className="text-gray-400 hover:text-white transition-colors duration-300">{t("FAQ")}</a></li>
            </ul>
          </div>
          <div>
            <h3 className="text-lg font-semibold mb-4">{t("Company")}</h3>
            <ul className="space-y-2">
              <li><a href="/about" className="text-gray-400 hover:text-white transition-colors duration-300">{t("About Us")}</a></li>
              <li><a href="/careers" className="text-gray-400 hover:text-white transition-colors duration-300">{t("Careers")}</a></li>
            </ul>
          </div>
          <div>
            <h3 className="text-lg font-semibold mb-4">{t("Contact Us")}</h3>
            <ul className="space-y-2">
              <li className="text-gray-400">{t("Phone: 1-929-461-4214")}</li>
              <li className="text-gray-400">{t("Email: admin@eatfiydash.com")}</li>
              <li className="text-gray-400">{t("Demo Location: 1343 Powell St, San Francisco, CA 94133")}</li>
            </ul>
          </div>
        </div>
        <div className="mt-8 pt-8 border-t border-gray-700">
          <p className="text-center text-gray-400">© {new Date().getFullYear()} {t("7dollar POS. All rights reserved.")}</p>
        </div>
      </div>
    </footer>
  );
};

export default Footer; 