import React from 'react';
import { LanguageSelector } from '../Language';

const Navbar = () => {
  return (
    <div>
      <style>
        {`
          /* Bootstrap Icons */
          @import url("https://cdnjs.cloudflare.com/ajax/libs/bootstrap-icons/1.4.0/font/bootstrap-icons.min.css");
        `}
      </style>

      <LanguageSelector />

    </div>
  )
}

export default Navbar